/** One side of a registration send: whether it reaches a far side, its
 * settled report, and what that report says about the side's pending flag. */

import type { PendingNotificationSide } from "#shared/attendees/notification-flags.ts";
import type { EmailEntry } from "#shared/email/index.ts";
import type { RegistrationEmailResult } from "#shared/email/registration.ts";
import {
  RegistrationDeliveryError,
  type RegistrationDeliveryResult,
} from "#shared/registration-package-facts.ts";

/** One settled send's report: whether a delivery was refused, and the
 * errors the send raised. */
type CompletedRegistrationDelivery = RegistrationDeliveryResult & {
  errors: readonly unknown[];
};

const completedRegistrationDelivery = (
  result: PromiseSettledResult<RegistrationDeliveryResult>,
): CompletedRegistrationDelivery => {
  if (result.status === "fulfilled") {
    return { ...result.value, errors: [] };
  }
  return result.reason instanceof RegistrationDeliveryError
    ? { errors: result.reason.reasons, failed: result.reason.failed }
    : { errors: [result.reason], failed: false };
};

/** What one settled send says about its side's flag. `accepted` is whether
 * the far side accepted the message the flag stands for. `ownerFailed` is
 * an owner-copy failure that no flag represents. */
type SideOutcome = { accepted: boolean; ownerFailed: boolean };

/** A webhook refusal is the webhooks flag's subject. A send that settled
 * with no refused delivery accepted. */
export const webhookOutcome = (
  result: PromiseSettledResult<RegistrationDeliveryResult>,
): SideOutcome => ({
  accepted: result.status === "fulfilled" && !result.value.failed,
  ownerFailed: false,
});

/** The buyer confirmation's refusal is the email flag's subject. The
 * per-message outcomes ride both settled states: the fulfilled value, and a
 * template error's enriched RegistrationDeliveryError. Any other rejection
 * threw before a delivery was attempted, so the side says nothing. */
export const emailOutcome = (
  result: PromiseSettledResult<RegistrationEmailResult>,
): SideOutcome => {
  const messages =
    result.status === "fulfilled"
      ? result.value
      : result.reason instanceof RegistrationDeliveryError
        ? result.reason
        : undefined;
  return messages === undefined
    ? { accepted: false, ownerFailed: false }
    : { accepted: !messages.buyerFailed, ownerFailed: messages.ownerFailed };
};

/** One side's settled send: its report and what it says about the flag. */
export type SideRun = {
  delivery: CompletedRegistrationDelivery;
  outcome: SideOutcome;
  side: PendingNotificationSide;
};

/** One side of a registration send. `attempted` is whether a queued send
 * reaches a far side at all. A send with nothing to attempt reports
 * `failed: false`. The far side saw nothing, so that report must not clear
 * the flag that says a send is owed. */
export type NotificationSide<Send> = {
  attempted: (entries: EmailEntry[]) => boolean;
  run: (send: Send) => Promise<Omit<SideRun, "side">>;
};

/** Close one side's own result type over its send and its outcome rule. */
export const notificationSide = <
  Send,
  Result extends RegistrationDeliveryResult,
>(spec: {
  attempted: (entries: EmailEntry[]) => boolean;
  outcome: (result: PromiseSettledResult<Result>) => SideOutcome;
  send: (send: Send) => Promise<Result>;
}): NotificationSide<Send> => ({
  attempted: spec.attempted,
  run: async (send) => {
    const [result] = await Promise.allSettled([spec.send(send)]);
    return {
      delivery: completedRegistrationDelivery(result),
      outcome: spec.outcome(result),
    };
  },
});
