import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { loadPaymentMoveSnapshot } from "#db/payment-admit-move.ts";
import { providerRefundCasesPart } from "#db/provider-refund-cases.ts";
import {
  createPaidListing,
  createRefundableAttendee,
  setupRefundTest,
} from "#test/features/admin/refunds-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { partlyRefundedCharge } from "#test-utils/payment-state.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import {
  postRefundAll,
  refundCompletes,
  refundIsRejected,
  submitRefund,
  withRefundMock,
} from "#test-utils/refund-routes.ts";

describeWithEnv("server (admin refund provider logging)", { db: true }, () => {
  describe("provider refund failures reach the error log", () => {
    const errors = setupErrorSpy();
    const loggedDetails = (): string[] =>
      errors.calls.map((call) => String(call.args[0]));

    it("a single refund the provider rejects is logged", async () => {
      const ctx = await setupRefundTest("pi_logfail_single");
      await withRefundMock(refundIsRejected, async () => {
        await submitRefund(ctx);
      });
      expect(
        loggedDetails().some((s) =>
          s.includes("Admin bulk refund failed for 1 payment(s)"),
        ),
      ).toBe(true);
      expect(loggedDetails().some((s) => s.includes("pi_logfail_single"))).toBe(
        false,
      );
    });

    it("a bulk refund the provider rejects is logged per attendee", async () => {
      const listing = await createPaidListing();
      await createRefundableAttendee(
        listing.id,
        "Bulk Fail",
        "bulkfail@example.com",
        "pi_logfail_bulk",
      );
      await withRefundMock(refundIsRejected, async () => {
        await postRefundAll(listing);
      });
      expect(
        loggedDetails().some((s) => s.includes("Admin bulk refund failed")),
      ).toBe(true);
    });

    it("an uncertain bulk refund answer becomes durable recovery work", async () => {
      const listing = await createPaidListing();
      await createRefundableAttendee(
        listing.id,
        "Bulk Throw",
        "bulkthrow@example.com",
        "pi_logfail_throw",
      );
      await withRefundMock(
        () =>
          Promise.resolve({
            kind: "uncertain",
            reason: "network_error",
          } as const),
        async () => {
          await postRefundAll(listing);
        },
      );
      expect((await readTestPart(providerRefundCasesPart())).cases).toEqual([
        expect.objectContaining({ state: "observing" }),
      ]);
    });

    it("a refused provider observation becomes durable owner work", async () => {
      const ctx = await setupRefundTest("pi_review_single");
      await withRefundMock(
        refundCompletes,
        async (mockRefund) => {
          await submitRefund(ctx);
          expect(mockRefund.calls).toEqual([]);
        },
        { charge: partlyRefundedCharge() },
      );

      expect(
        (await loadPaymentMoveSnapshot([ctx.attendee.id])).work.status,
      ).toBe("needs_provider_recovery");
    });
  });
});
