/**
 * One pass of the SumUp recovery task. Takes due checkouts, queries SumUp for
 * each one, and advances its row.
 *
 * Nothing here decides money. The provider read, payment engine, and moves
 * table each answer one question. This pass carries answers between them.
 */

import {
  applySumupRecoveryEvent,
  type DueSumupCheckout,
  delaySumupRecoveryCheck,
  getDueSumupCheckouts,
} from "#db/sumup-recovery.ts";
import type { RecoveryEventId } from "#payment/sumup-recovery-machine-spec.ts";
import { settlePaymentCallback } from "#routes/api/payment-callback.ts";
import { errorMessage } from "#shared/error-message.ts";
import { SUMUP_RECOVERY_BATCH } from "#shared/limits.ts";
import { ErrorCode, logDebug, logError } from "#shared/logger.ts";
import { dueBatchRunner } from "#shared/maintenance/definition.ts";
import { resolveSumupCheckoutById } from "#shared/sumup/checkout-resolution.ts";
import { sumupRecoveryOutcome } from "#shared/sumup/recovery.ts";

const checkRecoveryEvent = async (
  checkout: DueSumupCheckout,
): Promise<RecoveryEventId | null> => {
  try {
    const { reading, resolved } = await resolveSumupCheckoutById(
      checkout.sumupId,
      "SumUp",
    );
    return sumupRecoveryOutcome(
      reading,
      (await settlePaymentCallback(resolved)).kind,
    );
  } catch (error) {
    logError({
      code: ErrorCode.PAYMENT_SESSION,
      detail: `SumUp recovery check failed for ${checkout.sumupId}: ${errorMessage(error)}`,
    });
    return null;
  }
};

/** Ask about one checkout and record what the answer amounted to.
 *
 * Asking is caught per row: one checkout blowing up must not stop the rows
 * behind it. Recording the answer is not caught — a refused write is the
 * database's problem, not this row's, and throws to the task's own retry.
 */
const recoverOne = async (checkout: DueSumupCheckout): Promise<void> => {
  const event = await checkRecoveryEvent(checkout);
  if (event === null) {
    await delaySumupRecoveryCheck(checkout);
    return;
  }
  const wrote = await applySumupRecoveryEvent(checkout, event);
  // Losing the write means another runner answered this row first with the
  // same evidence. Its answer stands, so do not overwrite the check time it
  // just set.
  logDebug(
    "SumUp",
    wrote
      ? `Recovery check answered ${event}`
      : "Recovery check was beaten to a checkout",
  );
};

/** One pass of the SumUp checkout recovery task — see the module doc. */
export const runSumupRecovery = dueBatchRunner(
  getDueSumupCheckouts,
  recoverOne,
  SUMUP_RECOVERY_BATCH,
);
