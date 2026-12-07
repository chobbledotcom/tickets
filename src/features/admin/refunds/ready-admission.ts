// effects: pure
import {
  admitObservedRefund,
  type RefundAdmission,
} from "#payment/admit-refund.ts";
import type { ReadyRefundReference } from "./readiness.ts";

/** Judge one readiness-qualified reference without reading its provider again. */
export const readyRefundAdmission = (
  ready: ReadyRefundReference,
): RefundAdmission =>
  ready.kind === "already_returned"
    ? { kind: "already_returned" }
    : admitObservedRefund(ready.charge);
