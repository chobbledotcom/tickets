// effects: pure
import { namedError } from "#shared/named-error.ts";

/** The callback must retry before the site can confirm settlement. */
export class PaymentReconciliationError extends namedError(
  "PaymentReconciliationError",
) {}
