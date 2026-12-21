import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { FakeTime } from "@std/testing/time";
import { hmacHash } from "#crypto/hashing.ts";
import {
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { sql } from "#db/sql.ts";
import {
  applySquareLinkEndEvent,
  claimSquareLinkEnd,
  type DueSquareLinkEnd,
  forgetSquareLinkEnd,
  stageSquareLinkEnd,
} from "#db/square-link-ends.ts";
import {
  CHECKOUT_WINDOW_MS,
  PRUNE_PAYMENTS_RETENTION_MS,
  WEBHOOK_RETRY_WINDOW_DAYS,
} from "#shared/limits.ts";
import { nowMs } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  SQUARE_LINK_LEASE_MS,
  SQUARE_LINK_RETRY_MS,
} from "#shared/square/limits.ts";
import { squareLinkEndEventOf } from "#shared/square/link-end.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { dueRows, theAnswer } from "#test/shared/square/link-end-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  seedReleasedCheckoutText,
  seedReleasedSquareHandle,
} from "#test-utils/kek.ts";
import { expectQueryRows } from "#test-utils/query-rows.ts";

/** Square keeps an unpaid link payable for 180 days, and the webhook retries
 * follow. */
const nativeLifetime = 180 * DAY_MS;
const retryWindow = WEBHOOK_RETRY_WINDOW_DAYS * DAY_MS;
const requiredSquareRetentionMs = nativeLifetime + retryWindow;

const paidReply = theAnswer(
  409,
  '{"errors":[{"code":"ORDER_NOT_OPEN","detail":"Order has a PAID payment"}]}',
);

const claimDueLink = async (): Promise<DueSquareLinkEnd> => {
  const due = await dueRows();
  expect(due).toHaveLength(1);
  const row = requireValue(due[0], "No link is due");
  expect(row.state).toBe("pending");
  const lease = await claimSquareLinkEnd(row);
  return {
    ...row,
    claimedAt: requireValue(lease, "The link claim failed"),
    state: "ending",
  };
};

const boundaries = [
  ["just before native expiry", nativeLifetime - 1, true],
  ["at native expiry", nativeLifetime, true],
  ["just after native expiry", nativeLifetime + 1, true],
  ["just before the retry deadline", requiredSquareRetentionMs - 1, true],
  ["at the retry deadline", requiredSquareRetentionMs, true],
  ["just after the retry deadline", requiredSquareRetentionMs + 1, false],
] as const;

const order = {
  checkout_text_answers: JSON.stringify({
    booking: [{ questionId: 7, text: "Keep my answers" }],
    lines: [],
  }),
};

const states = ["pending", "ending", "gone"] as const;

/** Each checkout starts with a live link. Only one receives a payment. */
const stageCheckout = async (
  state: (typeof states)[number],
  linkEndsAt: string,
) => {
  const session = `sq_boundary_${state}`;
  const token = await sealCheckoutBundle(order);
  await linkCheckoutBundleToSession(token, session);
  await stageSquareLinkEnd(session, `link_${session}`, linkEndsAt);
  return { session, state, token };
};

/** What the prune kept of one staged checkout: its handle row and its sealed
 * order. */
const expectRetained = async (
  session: string,
  state: (typeof states)[number],
  token: string,
  kept: boolean,
  position?: string,
) => {
  await expectQueryRows(
    sql`SELECT state FROM square_link_ends WHERE session_index = ${await hmacHash(session)}`,
    kept && state !== "gone" ? [{ state }] : [],
  );
  expect(await openCheckoutBundle(token), position).toEqual(
    kept ? { record: order, status: "opened" } : { status: "missing" },
  );
};

describeWithEnv(
  "Square retention at the database boundary",
  { db: true },
  () => {
    it("keeps live and leased handles and all sealed orders through the last retry", async () => {
      using clock = new FakeTime("2026-04-01T00:00:00Z");
      const start = clock.now;
      const due = new Date(start + CHECKOUT_WINDOW_MS).toISOString();
      const samples = await Promise.all(
        states.map((state) => stageCheckout(state, due)),
      );
      await runDatabasePruning();
      for (const { session, token } of samples) {
        await expectRetained(session, "pending", token, true);
      }

      const [, leased, paid] = samples;
      await forgetSquareLinkEnd(requireValue(paid, "No paid checkout").session);
      clock.tick(CHECKOUT_WINDOW_MS);
      const index = await hmacHash(
        requireValue(leased, "No leased checkout").session,
      );
      const row = (await dueRows()).find(
        (entry) => entry.sessionIndex === index,
      );
      const lease = await claimSquareLinkEnd(
        requireValue(row, "The link is not due"),
      );
      expect(lease).toBe(
        new Date(clock.now + SQUARE_LINK_LEASE_MS).toISOString(),
      );

      for (const [position, age, kept] of boundaries) {
        clock.tick(start + age - clock.now);
        await runDatabasePruning();
        for (const { session, state, token } of samples) {
          await expectRetained(session, state, token, kept, position);
        }
      }
    });

    for (const pruneFirst of [true, false]) {
      const timing = pruneFirst ? "before" : "after";
      it(`keeps the order when cleanup runs ${timing} the paid reply to a retried delete`, async () => {
        using clock = new FakeTime("2026-04-01T00:00:00Z");
        const session = "sq_paid_on_retry";
        const token = await sealCheckoutBundle(order);
        clock.tick(DAY_MS);
        const linked = clock.now;
        const due = new Date(linked + CHECKOUT_WINDOW_MS).toISOString();
        await stageSquareLinkEnd(session, "link_paid_on_retry", due);
        await linkCheckoutBundleToSession(token, session);

        // A delayed task starts just early enough for one lease and one retry.
        clock.tick(
          nativeLifetime - SQUARE_LINK_LEASE_MS - SQUARE_LINK_RETRY_MS - 1,
        );
        const first = await claimDueLink();
        clock.tick(SQUARE_LINK_LEASE_MS);
        expect(await applySquareLinkEndEvent(first, "lease_expired")).toBe(
          true,
        );
        const second = await claimDueLink();
        const paid = squareLinkEndEventOf(paidReply);
        expect(await applySquareLinkEndEvent(first, paid)).toBe(false);
        const ambiguous = squareLinkEndEventOf(theAnswer(200, '{"id":"link"}'));
        expect(await applySquareLinkEndEvent(second, ambiguous)).toBe(true);
        await expectRetained(session, "pending", token, true);
        clock.tick(SQUARE_LINK_RETRY_MS - 1);
        expect(await dueRows()).toEqual([]);
        clock.tick(1);
        const retry = await claimDueLink();

        if (pruneFirst) {
          await runDatabasePruning();
          await expectRetained(session, "ending", token, true);
        }
        expect(await applySquareLinkEndEvent(retry, paid)).toBe(true);
        expect(await applySquareLinkEndEvent(retry, ambiguous)).toBe(false);
        if (!pruneFirst) await runDatabasePruning();
        await expectRetained(session, "gone", token, true);

        // Both deadlines start at the link bind, not the earlier seal.
        for (const age of [nativeLifetime, requiredSquareRetentionMs]) {
          clock.tick(linked + age - clock.now);
          await runDatabasePruning();
          await expectRetained(session, "gone", token, true);
        }
        clock.tick(1);
        await runDatabasePruning();
        await expectRetained(session, "gone", token, false);
      });
    }

    for (const delay of [CHECKOUT_WINDOW_MS, 100 * DAY_MS]) {
      it(`keeps released text through both deadlines after a paid reply at ${delay} ms`, async () => {
        using clock = new FakeTime("2026-04-01T00:00:00Z");
        const session = "sq_delayed_paid";
        const created = new Date(clock.now).toISOString();
        const projected = new Date(
          clock.now + CHECKOUT_WINDOW_MS,
        ).toISOString();
        await seedReleasedCheckoutText(
          session,
          { "7": "Bus" },
          created,
          projected,
        );
        await stageSquareLinkEnd(session, "link_delayed_paid", projected);
        clock.tick(delay);
        const held = await claimDueLink();
        const paid = squareLinkEndEventOf(paidReply);
        expect(await applySquareLinkEndEvent(held, paid)).toBe(true);
        await expectQueryRows(sql`SELECT state FROM square_link_ends`, []);

        const text = sql`SELECT link_ends_at FROM checkout_pending_answers`;
        const end = new Date(clock.now).toISOString();
        const hold = Math.max(PRUNE_PAYMENTS_RETENTION_MS - delay, retryWindow);
        const endedAt = clock.now;
        for (const elapsed of new Set([retryWindow, hold])) {
          clock.tick(endedAt + elapsed - clock.now);
          await runDatabasePruning();
          await expectQueryRows(text, [{ link_ends_at: end }]);
        }
        clock.tick(1);
        await runDatabasePruning();
        await expectQueryRows(text, []);
      });
    }

    it("text that a checkout from the released build staged waits for a Square link while its handle stays and through the webhook retries after the end the expiry task saw, and a Stripe or SumUp row goes on the payments clock", async () => {
      const clock = nowMs();
      using _clock = stub(Date, "now", () => clock);
      const at = (ageMs: number): string =>
        new Date(clock - ageMs).toISOString();
      const oldAge = PRUNE_PAYMENTS_RETENTION_MS + 1;
      const old = at(oldAge);
      // The released build wrote the checkout's end for Stripe and Square
      // alike: Stripe's own expiry, a day after the checkout started.
      const ended = at(oldAge - DAY_MS);
      const squareRow = async (session: string, createdAt: string) => {
        await seedReleasedCheckoutText(
          session,
          { "7": session },
          createdAt,
          ended,
        );
        await seedReleasedSquareHandle(session, `link_${session}`, createdAt);
      };
      await squareRow("sq_held", old);
      await squareRow("sq_last", at(requiredSquareRetentionMs));
      await squareRow("sq_past", at(requiredSquareRetentionMs + 1));
      await seedReleasedCheckoutText("sq_gone", { "7": "Gone" }, old, ended);
      const seen = at(WEBHOOK_RETRY_WINDOW_DAYS * DAY_MS);
      await seedReleasedCheckoutText("sq_seen", { "7": "Seen" }, old, seen);
      await seedReleasedCheckoutText("cs_old", { "7": "Old" }, old, ended);
      await seedReleasedCheckoutText("co_old", { "7": "SumUp" }, old);
      await seedReleasedCheckoutText("cs_new", { "7": "New" }, at(0), ended);

      await runDatabasePruning();

      const kept = await Promise.all(
        ["sq_held", "sq_last", "sq_seen", "cs_new"].map(hmacHash),
      );
      await expectQueryRows(
        sql`SELECT session_index FROM checkout_pending_answers ORDER BY session_index`,
        kept.toSorted().map((index) => ({ session_index: index })),
      );
    });

    it("text that a released Square checkout staged waits through the webhook retries after a late payment takes its handle away", async () => {
      const start = nowMs();
      const index = await hmacHash("sq_late");
      const staged = sql`SELECT session_index FROM checkout_pending_answers WHERE session_index = ${index}`;
      const pruneAt = async (clock: number) => {
        using _clock = stub(Date, "now", () => clock);
        await runDatabasePruning();
      };
      {
        using _clock = stub(Date, "now", () => start);
        const createdAt = new Date(
          start - PRUNE_PAYMENTS_RETENTION_MS - 1,
        ).toISOString();
        // The released build projected the end one checkout window after
        // the start. This payment lands long after that end.
        const projectedEnd = new Date(
          start - PRUNE_PAYMENTS_RETENTION_MS + DAY_MS,
        ).toISOString();
        await seedReleasedCheckoutText(
          "sq_late",
          { "7": "Late" },
          createdAt,
          projectedEnd,
        );
        await seedReleasedSquareHandle("sq_late", "link_sq_late", createdAt);
        await forgetSquareLinkEnd("sq_late");
      }

      await pruneAt(start + WEBHOOK_RETRY_WINDOW_DAYS * DAY_MS);
      await expectQueryRows(staged, [{ session_index: index }]);

      await pruneAt(start + (WEBHOOK_RETRY_WINDOW_DAYS + 1) * DAY_MS);
      await expectQueryRows(staged, []);
    });
  },
);
