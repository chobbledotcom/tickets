import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { singleRefundResultError } from "#routes/admin/attendee-refunds/single-result.ts";
import type { RefundBatchResult } from "#routes/admin/refunds/provider.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";

const ATTENDEE_ID = 42;

const requireResponse = (response: Response | null): Response => {
  if (response === null) throw new Error("The refund result had no error page");
  return response;
};

const counts = (
  changed: Partial<Extract<RefundBatchResult, { kind: "finished" }>["counts"]>,
): Extract<RefundBatchResult, { kind: "finished" }> => ({
  counts: {
    failedCount: 0,
    notRecordedCount: 0,
    pendingCount: 0,
    refundedCount: 0,
    ...changed,
  },
  kind: "finished",
});

type ErrorResultCase = {
  readonly message: string;
  readonly name: string;
  readonly result: RefundBatchResult;
  readonly status: number;
};

const ERROR_RESULTS: readonly ErrorResultCase[] = [
  {
    message:
      "A refund for this payment is still settling. Do not send the refund again. Refresh payment status after it completes.",
    name: "a run blocked by another claim",
    result: { kind: "blocked" },
    status: 409,
  },
  {
    message: "Provider evidence changed",
    name: "a readiness refusal",
    result: {
      counts: counts({ failedCount: 1 }).counts,
      kind: "not_ready",
      message: "Provider evidence changed",
      status: 502,
    },
    status: 502,
  },
  {
    message:
      "The payment provider sent the refund. It could not be recorded in Money. Fix Money, then refresh payment status. Do not send the refund again.",
    name: "money that has not been recorded",
    result: counts({ notRecordedCount: 1 }),
    status: 409,
  },
  {
    message:
      "A refund for this payment is still settling. Do not send the refund again. Refresh payment status after it completes.",
    name: "a provider-accepted refund",
    result: counts({ pendingCount: 1 }),
    status: 409,
  },
  {
    message: "Refund failed. The payment may have already been refunded.",
    name: "an ordinary failed send",
    result: counts({ failedCount: 1 }),
    status: 502,
  },
];

describe("single refund result", () => {
  for (const { message, name, result, status } of ERROR_RESULTS) {
    it(`explains ${name} without a redirect`, async () => {
      const response = await singleRefundResultError(result, ATTENDEE_ID, "");
      await expectFormError(requireResponse(response), message, status);
    });
  }

  it("needs no error page after one complete refund", async () => {
    const response = await singleRefundResultError(
      counts({ refundedCount: 1 }),
      ATTENDEE_ID,
      "",
    );
    expect(response).toBeNull();
  });
});
