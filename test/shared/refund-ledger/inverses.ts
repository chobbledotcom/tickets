import { expect } from "@std/expect";
import { eventGroup, legReference } from "#accounting/refs.ts";
import type { Transfer, TransferInput } from "#shared/ledger/types.ts";

/** Two identical amounts can belong to different sales. Match each stored
 * reference once, then check its direction, physical group and amount. */
export const expectExactRefund = async (
  originals: readonly Transfer[],
  refunds: readonly TransferInput[],
) => {
  expect(refunds).toHaveLength(originals.length);
  const byReference = new Map(refunds.map((leg) => [leg.reference, leg]));
  for (const leg of originals) {
    const reference = await legReference([
      "refund",
      leg.eventGroup,
      leg.reference,
    ]);
    expect(byReference.get(reference)).toMatchObject({
      amount: leg.amount,
      destination: leg.source,
      eventGroup: await eventGroup(["refund", leg.eventGroup]),
      kind: leg.kind === "payment" ? "refund_cash" : `refund_${leg.kind}`,
      reversesGroup: leg.eventGroup,
      source: leg.destination,
    });
  }
};
