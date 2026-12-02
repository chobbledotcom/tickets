/** A paid card checkout whose sealed order is gone, or will not open. The
 * webhook and the buyer's return page answer from where the session stands.
 * Only a session that is not settled is reported to the admin, and the site
 * never refunds it. The cancel page still answers.
 *
 * The shop is driven through its pages and the fake Stripe. Only the loss of
 * a stored row needs the database, because no visitor can delete one. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import type { PaymentRowState } from "#payment/row-state.ts";
import {
  type CardShop,
  cancelPage,
  checkOut,
  checkOutBalance,
  deliverPayment,
  returnPage,
  rosterOf,
  useCardShop,
} from "#test/blackbox/card-shop.ts";
import type { FakeCheckout } from "#test/blackbox/fake-stripe.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import {
  CLAIM_MIRROR,
  putRowState,
  REVIEW_MIRROR,
  refundClaimFixture,
  reviewCase,
  rowStateSlot,
  UNRECORDED_MIRROR,
} from "#test-utils/payment-claim.ts";
import { reservedPayment } from "#test-utils/processed-payments.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";

type LostReason = "order_missing" | "order_unreadable";

/** What the site knows of a refund of the lost order's payment. */
type RefundWords = "refund_asked" | "refund_none" | "refund_returned";

/** What the admin reads about a lost 20.00 order: the note on the listing,
 * the activity line, and the start of the error log entry. */
const reportOf = (
  checkout: FakeCheckout,
  why: LostReason,
  refund: RefundWords = "refund_none",
) => {
  const facts = {
    amount: "£20",
    provider: "Stripe",
    reason: t(`payment.lost_order.${why}`),
    reference: checkout.paymentIntent,
    refund: t(`payment.lost_order.${refund}`),
  };
  return {
    activity: t("payment.lost_order.activity", facts),
    error: `Paid checkout has no usable order: ${why} (session=${checkout.id}`,
    note: t("payment.lost_order.note", facts),
  };
};

const NOT_REPORTED = { activity: 0, error: 0, note: 0 };

/** The log line of a replay that only the ledger or a receipt shows as
 * settled. */
const SETTLED_ELSEWHERE =
  "Session already settled, as its ledger legs or its receipt show";

/** Refund work that an owner's refund can leave on a booked payment row: the
 * stored record, and the plain word that mirrors it. */
const BOOKED_ROWS: [string, PaymentRowState | null, string][] = [
  ["holds no refund work", null, ""],
  [
    "holds an owner review",
    { review: reviewCase({ kind: "partially_returned_obligation" }) },
    REVIEW_MIRROR,
  ],
  [
    "holds money not yet in the books",
    { unrecorded: { returnedAt: "2026-01-01T00:00:00.000Z" } },
    UNRECORDED_MIRROR,
  ],
  [
    "holds a refund claim",
    { claim: refundClaimFixture(1, "checking", "2026-01-01T00:00:00.000Z") },
    CLAIM_MIRROR,
  ],
];

/** The two kinds of paid checkout whose money the ledger records under its
 * own group: a booking, and the balance of an earlier booking. */
const LEDGER_PAYMENTS: [string, (shop: CardShop) => Promise<FakeCheckout>][] = [
  ["a booking", checkOut],
  ["a balance payment", checkOutBalance],
];

const timesIn = (html: string, text: string): number =>
  html.split(text).length - 1;

describeWithEnv(
  "a sealed card checkout whose order is gone",
  { db: true },
  () => {
    const { checkedOut, open } = useCardShop();

    const loseOrders = () => runWrite(sql`DELETE FROM checkout_bundles`);

    /** No attendee is on the roster, and Stripe was asked for no refund. */
    const expectNothingBookedOrRefunded = async (opened: CardShop) => {
      expect(await rosterOf(opened)).toEqual([]);
      expect(opened.fake.refunds).toEqual([]);
    };

    /** How often the admin's pages show each part of a report: the listing
     * page holds the note, and the log page holds the other two. */
    const shown = async (
      opened: CardShop,
      report: ReturnType<typeof reportOf>,
    ) => {
      const listing = await opened.owner.get(
        `/admin/listing/${opened.listing.id}`,
      );
      const log = await opened.owner.get("/admin/log");
      return {
        activity: timesIn(log.html, report.activity),
        error: timesIn(log.html, report.error),
        note: timesIn(listing.html, report.note),
      };
    };

    /** How often the admin's log page shows a line. */
    const logged = async (opened: CardShop, line: string) =>
      timesIn((await opened.owner.get("/admin/log")).html, line);

    /** What the buyer's return page answers for a session whose order is gone,
     * how often the admin sees its report, and that nothing was booked or
     * refunded. */
    const expectReturnAnswer = async (
      opened: CardShop,
      checkout: FakeCheckout,
      answer: { message: string; seen: typeof NOT_REPORTED; status: number },
    ) => {
      const page = await returnPage(checkout);

      expect(page.status).toBe(answer.status);
      expect(page.html).toContain(answer.message);
      expect(await shown(opened, reportOf(checkout, "order_missing"))).toEqual(
        answer.seen,
      );
      await expectNothingBookedOrRefunded(opened);
    };

    test("a paid session that is not settled is reported once, refused for a retry, and never refunded", async () => {
      const { checkout, opened } = await checkedOut();
      const report = reportOf(checkout, "order_missing");
      expect(await shown(opened, report)).toEqual(NOT_REPORTED);
      await loseOrders();

      expect((await deliverPayment(opened, checkout)).status).toBe(503);
      expect((await deliverPayment(opened, checkout)).status).toBe(503);

      await expectReturnAnswer(opened, checkout, {
        message: t("payment.error.verification_failed"),
        seen: { activity: 1, error: 3, note: 1 },
        status: 503,
      });
    });

    /** A payment refused because its listing closed, whose refund Stripe
     * finished or still holds: whether Stripe holds the refund, the answer
     * to the first delivery, and what the report says of the refund. */
    const REFUSED_PAYMENTS: [string, boolean, number, RefundWords][] = [
      ["has not finished", true, 503, "refund_asked"],
      ["finished", false, 200, "refund_returned"],
    ];

    for (const [name, held, firstStatus, refund] of REFUSED_PAYMENTS) {
      test(`a refused payment whose refund Stripe ${name} is reported with that refund, not as never refunded`, async () => {
        const opened = await open();
        if (held) opened.fake.holdRefunds();
        const checkout = await checkOut(opened);
        const closed = await opened.api.put(
          `/api/admin/listings/${opened.listing.id}`,
          { active: false },
        );
        expect(closed.status).toBe(200);
        expect((await deliverPayment(opened, checkout)).status).toBe(
          firstStatus,
        );
        await loseOrders();
        await runWrite(sql`DELETE FROM processed_payments`);

        expect((await deliverPayment(opened, checkout)).status).toBe(503);

        expect(
          await shown(opened, reportOf(checkout, "order_missing", refund)),
        ).toEqual({ activity: 1, error: 1, note: 1 });
        expect(
          await shown(opened, reportOf(checkout, "order_missing")),
        ).toEqual({ ...NOT_REPORTED, error: 1 });
        expect(opened.fake.refunds).toEqual([
          { amount: 2000, paymentIntent: checkout.paymentIntent },
        ]);
      });
    }

    test("a delivery that finds another delivery's reservation on a gone order is told to wait, with no note", async () => {
      const { checkout, opened } = await checkedOut();
      await loseOrders();
      await reservedPayment(checkout.id);

      expect((await deliverPayment(opened, checkout)).status).toBe(409);

      await expectReturnAnswer(opened, checkout, {
        message: t("payment.error.being_processed"),
        seen: NOT_REPORTED,
        status: 409,
      });
    });

    test("a gone order with an abandoned reservation warns once and asks for a retry", async () => {
      const { checkout, opened } = await checkedOut();
      await loseOrders();
      await reservedPayment(checkout.id);
      await runWrite(
        sql`UPDATE processed_payments SET processed_at = ${"1970-01-01T00:00:00.000Z"}
          WHERE payment_session_id = ${checkout.id}`,
      );

      expect((await deliverPayment(opened, checkout)).status).toBe(503);
      expect((await returnPage(checkout)).status).toBe(503);
      const report = reportOf(checkout, "order_missing");
      expect(await shown(opened, report)).toEqual({
        activity: 1,
        error: 2,
        note: 1,
      });
      await expectNothingBookedOrRefunded(opened);
    });

    test("an order that will not open is reported with its own reason, and never refunded", async () => {
      const { checkout, opened } = await checkedOut();
      await runWrite(sql`UPDATE checkout_bundles SET sealed = ${"enc:1:AAAA"}`);

      expect((await deliverPayment(opened, checkout)).status).toBe(503);

      expect(
        await shown(opened, reportOf(checkout, "order_unreadable")),
      ).toEqual({ activity: 1, error: 1, note: 1 });
      await expectNothingBookedOrRefunded(opened);
    });

    test("the return page alone reports a paid session that is not settled", async () => {
      const { checkout, opened } = await checkedOut();
      await loseOrders();
      opened.fake.pay(checkout);

      await expectReturnAnswer(opened, checkout, {
        message: t("payment.error.verification_failed"),
        seen: { activity: 1, error: 1, note: 1 },
        status: 503,
      });
    });

    test("a receipt whose payment row was pruned answers as settled, books nobody, and raises no lost order", async () => {
      const opened = await open();
      const checkout = await checkOut(opened);
      const turnListing = (route: "deactivate" | "reactivate") =>
        opened.api.post(
          `/api/admin/listings/${opened.listing.id}/${route}`,
          {},
        );
      await turnListing("deactivate");
      await deliverPayment(opened, checkout);
      const refunds = [...opened.fake.refunds];
      await runWrite(sql`DELETE FROM processed_payments`);
      await turnListing("reactivate");

      const replay = await deliverPayment(opened, checkout);
      const page = await returnPage(checkout);

      expect(replay.status).toBe(200);
      expect(page.status).toBe(200);
      expect(page.html).toContain(t("payment.error.already_handled"));
      expect(await rosterOf(opened)).toEqual([]);
      expect(opened.fake.refunds).toEqual(refunds);
      expect(await logged(opened, SETTLED_ELSEWHERE)).toBe(1);
      expect(await shown(opened, reportOf(checkout, "order_missing"))).toEqual(
        NOT_REPORTED,
      );
    });

    test("a webhook retries when the payment row goes after it finds a receipt", async () => {
      const { checkout, opened } = await checkedOut();
      expect((await deliverPayment(opened, checkout)).status).toBe(200);

      const db = rawDbClient();
      const restore = wrapDbClient({
        batch: () => {},
        execute: () => null,
        takeBatch: (statements, mode) => {
          if (!statements.some(({ sql }) => sql.includes("AS claimed"))) {
            return null;
          }
          return (async () => {
            const standing = await db.batch(statements, mode);
            await db.execute(
              sql`DELETE FROM processed_payments WHERE payment_session_id = ${checkout.id}`,
            );
            return standing;
          })();
        },
      });
      try {
        expect((await deliverPayment(opened, checkout)).status).toBe(503);
      } finally {
        restore();
      }

      expect((await deliverPayment(opened, checkout)).status).toBe(200);
      expect(await rosterOf(opened)).toEqual([["Sealed Buyer", 2]]);
      expect(opened.fake.refunds).toEqual([]);
    });

    test("a receipt still answers after the owner deletes its attendee", async () => {
      const { checkout, opened } = await checkedOut();
      expect((await deliverPayment(opened, checkout)).status).toBe(200);
      const [attendee] = await getAttendeesRaw(opened.listing.id);
      const deletePath = `/admin/attendees/${attendee!.id}/delete`;
      const deleted = await opened.owner.submit(deletePath, {
        confirmIdentifier: "Sealed Buyer",
        releaseBookings: "on",
      });
      expect(deleted.status).toBe(302);
      expect(await rosterOf(opened)).toEqual([]);

      await expectReturnAnswer(opened, checkout, {
        message: t("payment.error.already_handled"),
        seen: NOT_REPORTED,
        status: 200,
      });
      const replay = await deliverPayment(opened, checkout);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual({
        error: "This payment has already been processed.",
        processed: false,
        received: true,
      });
      await expectNothingBookedOrRefunded(opened);
    });

    for (const [name, work, mirror] of BOOKED_ROWS) {
      test(`a booked session whose payment row ${name} answers as settled, with no report`, async () => {
        const { checkout, opened } = await checkedOut();
        await deliverPayment(opened, checkout);
        if (work !== null) {
          await putRowState(checkout.id, await rowStateSlot(work), mirror);
        }
        await loseOrders();

        const page = await returnPage(checkout);
        const replay = await deliverPayment(opened, checkout);

        expect(page.status).toBe(200);
        expect(page.html).toContain('data-payment-result="success"');
        expect(page.html).not.toContain('http-equiv="refresh"');
        expect(replay.status).toBe(200);
        expect(await replay.json()).toEqual({
          error: "This payment has already been processed.",
          processed: false,
          received: true,
        });
        expect(await rosterOf(opened)).toEqual([["Sealed Buyer", 2]]);
        expect(
          await logged(
            opened,
            "Session already booked, and its sealed order was pruned",
          ),
        ).toBe(1);
        expect(
          await shown(opened, reportOf(checkout, "order_missing")),
        ).toEqual(NOT_REPORTED);
      });
    }

    test("a refunded session shows its refund message, not success, and is not refunded again", async () => {
      const { checkout, opened } = await checkedOut();
      await deliverPayment(opened, checkout, { charged: 1999 });
      await loseOrders();

      const page = await returnPage(checkout);
      const replay = await deliverPayment(opened, checkout, { charged: 1999 });

      expect(page.status).toBe(200);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual({
        error: "This payment has already been processed.",
        processed: false,
        received: true,
      });
      expect(page.html).not.toContain('data-payment-result="success"');
      expect(page.html).toContain(t("payment.failure.refunded"));
      expect(opened.fake.refunds).toEqual([
        { amount: 1999, paymentIntent: checkout.paymentIntent },
      ]);
      expect(
        await logged(
          opened,
          "Session already ended with a final outcome, and its sealed order was pruned",
        ),
      ).toBe(1);
      expect(await shown(opened, reportOf(checkout, "order_missing"))).toEqual(
        NOT_REPORTED,
      );
    });

    for (const [name, pay] of LEDGER_PAYMENTS) {
      test(`${name} found only in the ledger says it was already handled`, async () => {
        const opened = await open();
        const checkout = await pay(opened);
        await deliverPayment(opened, checkout);
        await loseOrders();
        await runWrite(sql`DELETE FROM processed_payments`);

        const page = await returnPage(checkout);
        const replay = await deliverPayment(opened, checkout);

        expect(page.status).toBe(200);
        expect(page.html).toContain(t("payment.error.already_handled"));
        expect(replay.status).toBe(200);
        expect(await logged(opened, SETTLED_ELSEWHERE)).toBe(1);
        expect(
          await shown(opened, reportOf(checkout, "order_missing")),
        ).toEqual(NOT_REPORTED);
        expect(opened.fake.refunds).toEqual([]);
      });
    }

    test("reads the order and where the session stands from the primary, so a lagging replica cannot reopen a settled session", async () => {
      const { checkout, opened } = await checkedOut();
      await deliverPayment(opened, checkout);
      await loseOrders();
      const read = spy((_read: string, _where: string) => {});
      const label = (text: string): string | null => {
        if (text.includes("FROM checkout_bundles")) return "order";
        if (text.includes("AS recorded")) return "standing";
        return null;
      };
      const note = (text: string, where: string): void => {
        const found = label(text);
        if (found !== null) read(found, where);
      };
      const restore = wrapDbClient({
        batch: (statements, mode) => {
          for (const statement of statements) {
            note(statement.sql, `batch:${mode}`);
          }
        },
        execute: (statement) => {
          note(statement.sql, "execute");
          return null;
        },
      });
      try {
        await deliverPayment(opened, checkout);
      } finally {
        restore();
      }

      expect(read.calls.map(({ args }) => args)).toEqual([
        ["order", "batch:write"],
        ["standing", "batch:write"],
      ]);
    });

    test("the cancel page still answers, with no link back to the booking page", async () => {
      const { checkout, opened } = await checkedOut();
      const retryLink = `href="/ticket/${opened.listing.slug}"`;
      expect((await cancelPage(checkout)).html).toContain(retryLink);
      await loseOrders();

      const page = await cancelPage(checkout);

      expect(page.status).toBe(200);
      expect(page.html).toContain('data-payment-result="cancel"');
      expect(page.html).not.toContain(retryLink);
    });
  },
);
