/** The API and the site sign the same facts that the write checks. */
import { hmacHashSync } from "#crypto/hashing.ts";
import {
  analyzeAllocationLossImpact,
  type LossAllocationRow,
  type LossHold,
  lossPreviewMessage,
} from "#shared/stock/allocations/loss-impact.ts";
import type { TrackingMode } from "#shared/stock/primitives.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export const reviewAllocationLoss = (input: {
  readonly allocation: {
    readonly id: number;
    readonly quantity: number;
    readonly revision: number;
  };
  readonly holds: readonly LossHold[];
  readonly item: {
    readonly id: number;
    readonly quantity: number;
    readonly sku: string;
    readonly trackingMode: TrackingMode;
  };
  readonly remainingActive: readonly LossAllocationRow[];
  readonly today: DateString;
}) => {
  const { allocation, item, today } = input;
  const impact = analyzeAllocationLossImpact({
    holds: input.holds,
    item,
    losingQuantity: allocation.quantity,
    remainingActive: input.remainingActive,
    today,
  });
  const message = lossPreviewMessage({
    impact,
    itemId: item.id,
    losingAllocationId: allocation.id,
    losingQuantity: allocation.quantity,
    losingRevision: allocation.revision,
    sku: item.sku,
    today,
  });
  return { impact, previewToken: hmacHashSync(`stock-loss:${message}`) };
};
