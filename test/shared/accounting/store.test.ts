import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { LedgerConflictError } from "#accounting/conflicts.ts";
import { allTransfers, transfersByAccount } from "#accounting/queries.ts";
import {
  postTransferGroupBatches,
  postTransferGroups,
  postTransfers,
  postTransfersTx,
} from "#accounting/store.ts";
import { withTransaction } from "#db/client.ts";
import { account } from "#shared/ledger/account.ts";
import { balanceOf } from "#shared/ledger/project.ts";
import type { TransferInput } from "#shared/ledger/types.ts";
import { rejectedError } from "#test-utils/errors.ts";
import {
  saleAndPayment,
  transfersByEventGroup,
  tx,
  useTransactionalDb,
} from "#test-utils/ledger.ts";

describe("db > accounting > store", () => {
  useTransactionalDb();

  describe("postTransfers", () => {
    it("round-trips an event and feeds the balance projections", async () => {
      const attendee = account("attendee", 3);
      const revenue = account("revenue", 7);
      await postTransfers([
        tx({ destination: revenue, reference: "sale-1", source: attendee }),
        tx({
          destination: attendee,
          reference: "pay-1",
          source: account("external", "world"),
        }),
      ]);
      expect((await allTransfers()).length).toBe(2);
      expect(balanceOf(attendee)(await transfersByAccount(attendee))).toBe(0);
      expect(balanceOf(revenue)(await transfersByAccount(revenue))).toBe(5000);
    });

    it("replaying the same event writes nothing", async () => {
      const legs = saleAndPayment();
      await postTransfers(legs);
      expect((await allTransfers()).length).toBe(2);
      await postTransfers(legs);
      expect((await allTransfers()).length).toBe(2);
    });

    it("rejects replaying an event group with a changed leg", async () => {
      const original = saleAndPayment();
      await postTransfers(original);
      // Same event group and references, but one leg's amount differs — not an
      // idempotent replay, so the single-event guard must reject it.
      const tampered = [
        { ...original[0]!, amount: original[0]!.amount + 1 },
        original[1]!,
      ];
      const error = await rejectedError(postTransfers(tampered));
      expect(error).toBeInstanceOf(LedgerConflictError);
      expect((await allTransfers()).length).toBe(2); // the original legs, untouched
    });

    it("rejects a reversal whose original transfer is absent", async () => {
      // A reverses_id pointing at no stored transfer must be refused before the
      // insert, so it never uses up the unique one-void-per-original slot.
      const error = await rejectedError(
        postTransfers([
          tx({
            eventGroup: "orphan-void",
            reference: "orphan-void",
            reversesId: 999,
          }),
        ]),
      );
      expect(error).toBeInstanceOf(LedgerConflictError);
      assertStringIncludes(error.message, "refers to no transfer");
      expect((await allTransfers()).length).toBe(0);
    });

    it("rejects duplicate references within one post", async () => {
      const error = await rejectedError(
        postTransfers([
          tx({ reference: "dup" }),
          tx({
            destination: account("fee_income", "booking"),
            reference: "dup",
          }),
        ]),
      );
      // The exact message matters: this guard runs before any database work,
      // so the batch never opens a transaction. The batch-level guard reports
      // a different message, which would not satisfy this.
      expect(error.message).toBe(
        "postTransfers: duplicate reference within one event",
      );
      expect((await allTransfers()).length).toBe(0);
    });

    it("rejects a colliding reference without committing the other legs", async () => {
      await postTransfers([tx({ eventGroup: "evt-a", reference: "shared" })]);
      // evt-b reuses evt-a's reference for one leg and adds a fresh leg. The
      // collision is caught before inserting, so the fresh leg is never written
      // (a post-insert check would leave it behind as a partial event).
      const error = await rejectedError(
        postTransfers([
          tx({ eventGroup: "evt-b", reference: "shared" }),
          tx({
            destination: account("fee_income", "booking"),
            eventGroup: "evt-b",
            reference: "fresh-leg",
          }),
        ]),
      );
      expect(error).toBeInstanceOf(LedgerConflictError);
      expect((await allTransfers()).length).toBe(1);
    });

    it("rejects an invalid transfer before writing anything", async () => {
      const error = await rejectedError(
        postTransfers([tx({ amount: 0, reference: "bad" })]),
      );
      assertStringIncludes(error.message, "non_positive_amount");
      expect((await allTransfers()).length).toBe(0);
    });

    it("rejects legs that span more than one event group", async () => {
      const error = await rejectedError(
        postTransfers([
          tx({ eventGroup: "evt-a", reference: "a" }),
          tx({ eventGroup: "evt-b", reference: "b" }),
        ]),
      );
      expect(error.message).toBe(
        "postTransfers: every leg must share one eventGroup (got evt-a, evt-b)",
      );
    });

    it("replaying a single-leg event skips it rather than posting again", async () => {
      const lone = [tx({ eventGroup: "lone", reference: "lone-sale" })];
      await postTransfers(lone);
      await postTransfers(lone);
      expect((await transfersByEventGroup("lone")).length).toBe(1);
    });

    it("treats an empty post as a no-op", async () => {
      await postTransfers([]);
      expect((await allTransfers()).length).toBe(0);
    });
  });

  describe("postTransfersTx (composed in a wider transaction)", () => {
    it("commits the legs with the surrounding transaction", async () => {
      await withTransaction((t) => postTransfersTx(t, saleAndPayment()));
      expect((await allTransfers()).length).toBe(2);
    });

    it("rolls the legs back when the surrounding transaction fails", async () => {
      // The whole point of the tx-scoped variant: a later failure in the same
      // transaction undoes the ledger legs, so a booking and its legs are
      // all-or-nothing.
      const error = await rejectedError(
        withTransaction(async (t) => {
          await postTransfersTx(t, saleAndPayment());
          throw new Error("surrounding work failed");
        }),
      );
      assertStringIncludes(error.message, "surrounding work failed");
      expect((await allTransfers()).length).toBe(0);
    });

    it("rejects an invalid transfer before writing anything", async () => {
      // The pre-DB validation is part of this path's contract too, not just
      // the batch poster's: a malformed leg must abort the whole transaction.
      const error = await rejectedError(
        withTransaction((t) =>
          postTransfersTx(t, [tx({ amount: -5, reference: "bad" })]),
        ),
      );
      assertStringIncludes(error.message, "non_positive_amount");
      expect((await allTransfers()).length).toBe(0);
    });

    it("skips an already-posted event as an idempotent replay", async () => {
      // The in-transaction poster the booking path uses must be idempotent too:
      // re-posting an event whose legs already match writes nothing rather than
      // doubling the ledger.
      await withTransaction((t) => postTransfersTx(t, saleAndPayment()));
      await withTransaction((t) => postTransfersTx(t, saleAndPayment()));
      expect((await allTransfers()).length).toBe(2);
    });

    it("rejects a reference already owned by a different event", async () => {
      // A reference is globally unique to one event; reusing it under a new event
      // group is a conflict, caught before the write opens.
      await withTransaction((t) =>
        postTransfersTx(t, [tx({ eventGroup: "e1", reference: "shared" })]),
      );
      const error = await rejectedError(
        withTransaction((t) =>
          postTransfersTx(t, [tx({ eventGroup: "e2", reference: "shared" })]),
        ),
      );
      expect(error).toBeInstanceOf(LedgerConflictError);
      assertStringIncludes(
        error.message,
        "already belongs to a different event",
      );
      expect((await allTransfers()).length).toBe(1);
    });

    it("validates a reversal against the stored original it reads in-tx", async () => {
      // The in-transaction poster checks a reversing leg against the original it
      // links to, read through its own transaction — the admin-void path. Post the
      // original, then void it by the stored id in a separate event.
      await withTransaction((t) =>
        postTransfersTx(t, [tx({ eventGroup: "orig", reference: "sale" })]),
      );
      const origId = (await transfersByEventGroup("orig"))[0]!.id;
      await withTransaction((t) =>
        postTransfersTx(t, [
          tx({
            destination: account("attendee", 1),
            eventGroup: "void",
            reference: "void",
            reversesId: origId,
            source: account("revenue", 1),
          }),
        ]),
      );
      expect((await transfersByEventGroup("void")).length).toBe(1);
    });

    it("rejects an in-tx reversal whose original does not exist", async () => {
      // selectById returns null for an unknown id; the void then refers to no
      // transfer and is refused before any write.
      const error = await rejectedError(
        withTransaction((t) =>
          postTransfersTx(t, [
            tx({ eventGroup: "void", reference: "void", reversesId: 9999 }),
          ]),
        ),
      );
      expect(error).toBeInstanceOf(LedgerConflictError);
      assertStringIncludes(error.message, "refers to no transfer");
      expect((await allTransfers()).length).toBe(0);
    });
  });

  describe("postTransferGroups (one atomic batch of many events)", () => {
    /** A sale+payment event for `attendeeId`, isolated under its own group. */
    const event = (group: string, attendeeId: number): TransferInput[] => [
      tx({
        destination: account("revenue", attendeeId),
        eventGroup: group,
        reference: `sale-${group}`,
        source: account("attendee", attendeeId),
      }),
      tx({
        destination: account("attendee", attendeeId),
        eventGroup: group,
        reference: `pay-${group}`,
        source: account("external", "world"),
      }),
    ];

    it("posts many independent events together and feeds projections", async () => {
      await postTransferGroups([event("evt-a", 1), event("evt-b", 2)]);
      expect((await allTransfers()).length).toBe(4);
      const rev1 = account("revenue", 1);
      const rev2 = account("revenue", 2);
      expect(balanceOf(rev1)(await transfersByAccount(rev1))).toBe(5000);
      expect(balanceOf(rev2)(await transfersByAccount(rev2))).toBe(5000);
    });

    it("replays an already-stored event as a skip while inserting the new one", async () => {
      await postTransferGroups([event("evt-a", 1)]);
      // evt-a's two stored legs are re-loaded and matched (a skip); evt-b is new.
      await postTransferGroups([event("evt-a", 1), event("evt-b", 2)]);
      expect((await allTransfers()).length).toBe(4);
      expect((await transfersByEventGroup("evt-a")).length).toBe(2);
      expect((await transfersByEventGroup("evt-b")).length).toBe(2);
    });

    it("rejects a changed leg on an already-stored event, writing nothing", async () => {
      await postTransferGroups([event("evt-a", 1)]);
      const [sale, pay] = event("evt-a", 1);
      const error = await rejectedError(
        postTransferGroups([[{ ...sale!, amount: 9999 }, pay!]]),
      );
      expect(error).toBeInstanceOf(LedgerConflictError);
      assertStringIncludes(error.message, "amount");
      expect((await allTransfers()).length).toBe(2);
    });

    it("rejects a reference that already belongs to a different event", async () => {
      await postTransfers([tx({ eventGroup: "evt-a", reference: "shared" })]);
      const error = await rejectedError(
        postTransferGroups([
          [tx({ eventGroup: "evt-b", reference: "shared" })],
        ]),
      );
      expect(error).toBeInstanceOf(LedgerConflictError);
      assertStringIncludes(error.message, "different event");
      expect((await allTransfers()).length).toBe(1);
    });

    it("posts clean batches while returning a stored conflict beside them", async () => {
      await postTransfers([tx({ eventGroup: "evt-a", reference: "shared" })]);
      const results = await postTransferGroupBatches([
        [event("evt-clean", 2)],
        [[tx({ eventGroup: "evt-conflict", reference: "shared" })]],
      ]);

      expect(results[0]).toMatchObject({ kind: "posted" });
      expect(results[1]).toMatchObject({ kind: "conflict" });
      expect((await allTransfers()).length).toBe(3);
    });

    it("rejects a duplicate reference across two groups in the batch", async () => {
      const error = await rejectedError(
        postTransferGroups([
          [tx({ eventGroup: "evt-a", reference: "dup" })],
          [
            tx({
              destination: account("fee_income", "booking"),
              eventGroup: "evt-b",
              reference: "dup",
            }),
          ],
        ]),
      );
      assertStringIncludes(
        error.message,
        "duplicate reference across the batch",
      );
      expect((await allTransfers()).length).toBe(0);
    });

    it("rejects two groups that share an eventGroup in the batch", async () => {
      // Each group is meant to be one event; two sharing a group would both plan
      // against the same snapshot and merge into one event's legs, breaking a
      // later idempotent replay of either.
      const error = await rejectedError(
        postTransferGroups([
          [tx({ eventGroup: "evt-shared", reference: "a" })],
          [
            tx({
              destination: account("fee_income", "booking"),
              eventGroup: "evt-shared",
              reference: "b",
            }),
          ],
        ]),
      );
      assertStringIncludes(
        error.message,
        "duplicate eventGroup across the batch",
      );
      expect((await allTransfers()).length).toBe(0);
    });

    it("validates every group up front, rejecting the whole batch before any write", async () => {
      const error = await rejectedError(
        postTransferGroups([
          event("evt-a", 1),
          [tx({ amount: 0, eventGroup: "evt-b", reference: "bad" })],
        ]),
      );
      assertStringIncludes(error.message, "non_positive_amount");
      // All-or-nothing: the valid group is not written either.
      expect((await allTransfers()).length).toBe(0);
    });

    it("treats an all-empty batch as a no-op", async () => {
      await postTransferGroups([[], []]);
      expect((await allTransfers()).length).toBe(0);
    });

    it("posts non-empty groups around empty groups", async () => {
      await postTransferGroups([[], event("evt-a", 1), []]);
      expect((await allTransfers()).length).toBe(2);
    });

    it("posts a valid reversal, checking it against the pre-loaded original", async () => {
      await postTransfers([tx({ eventGroup: "evt-1", reference: "sale" })]);
      const originalId = (await transfersByEventGroup("evt-1"))[0]!.id;
      await postTransferGroups([
        [
          tx({
            destination: account("attendee", 1),
            eventGroup: "evt-2",
            reference: "void",
            reversesId: originalId,
            source: account("revenue", 1),
          }),
        ],
      ]);
      expect((await transfersByEventGroup("evt-2")).length).toBe(1);
    });

    it("rejects a reversal whose original is missing", async () => {
      const error = await rejectedError(
        postTransferGroups([
          [
            tx({
              destination: account("attendee", 1),
              eventGroup: "evt-2",
              reference: "void",
              reversesId: 999_999,
              source: account("revenue", 1),
            }),
          ],
        ]),
      );
      expect(error).toBeInstanceOf(LedgerConflictError);
      assertStringIncludes(error.message, "refers to no transfer");
    });
  });
});
