/**
 * What a payment callback amounted to, and the one place that works it out.
 *
 * Three callers tell us about a checkout: the provider's webhook, the
 * buyer's success redirect, and the SumUp recovery check. Each needs the same
 * answer: was this booked, is the money accounted for, must the provider
 * answer again. Each runs this, and none decides money for itself.
 *
 * - The webhook turns the answer into an HTTP response.
 * - The redirect turns it into a page.
 * - The recovery task turns it into the event that moves its row along.
 */

import {
  isSessionRejection,
  type SessionRejection,
} from "#payment/validated-session.ts";
import {
  classifySessionIntent,
  type SessionIntentResult,
} from "#routes/api/payment-processing/classify.ts";
import { processPaymentSession } from "#routes/api/payment-processing/index.ts";
import {
  type RejectedCharge,
  settleRejectedCharge,
} from "#routes/api/payment-processing/rejected-target.ts";
import type {
  PaymentFailureResult,
  PaymentResult,
} from "#routes/api/webhook-types.ts";
import type { BookingIntent } from "#shared/booking-intent.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import {
  getPaymentProviderForExistingPayments,
  type RetrieveSessionResult,
  type ValidatedPaymentSession,
  type WebhookSessionResult,
} from "#shared/payments.ts";

/** A session the provider resolved and the boundary can read. */
type FoundSession = { readonly session: ValidatedPaymentSession };

/** A signed, readable booking the engine ran. */
type ProcessedBooking = FoundSession & {
  readonly intent: BookingIntent;
  /** The booking's first listing, which a failure is blamed on in the log. */
  readonly listingId: number | undefined;
};

/** A booking the engine did not book. `result.error` is what the provider is
 * told. `failureDetail(result)` is diagnostic and is never shown to a buyer. */
type EngineFailure = ProcessedBooking & {
  readonly result: PaymentFailureResult;
};

/** One arm for each kind, each carrying the same fields. */
type Arms<Kind extends string, Fields = unknown> = Kind extends string
  ? { readonly kind: Kind } & Fields
  : never;

/** What reading the provider's session came back as. A rejected charge is
 * chased for its money here, before anything else, so every caller settles it
 * the same way.
 *
 * - `rejected`: not readable, and nothing is left owing. The money came
 *   back, or the provider never took it.
 * - `rejected_unsettled`: not readable, and a needed return did not go
 *   through. Ask again.
 * - `unrecognised`: no session of ours answers to this. Nothing to do, ever.
 * - `found`: a readable session, still to be settled. */
export type SessionRead =
  | Arms<"rejected" | "rejected_unsettled", RejectedCharge>
  | Arms<"unrecognised">
  | Arms<"found", FoundSession>;

/** Reading by session id also finds the provider first. A webhook found its
 * provider when it checked the signature, so only this read can lack one. */
export type ReadById = SessionRead | Arms<"no_provider">;

/** What a found session amounted to. Exhaustive, so every caller has to say
 * what it does about each answer rather than falling through to a default.
 * "Nothing happened" and "the money is stuck" must never share an arm.
 * - `failed`: the checkout was declined or expired, so nobody can pay it.
 * - `unpaid`: the session is not paid yet.
 * - `unverifiable`: paid, but not provably ours. Do not touch the money.
 * - `unreadable`: ours and signed, but the booking does not read. Ask again.
 * - `held`: another request holds the reservation now. Ask again.
 * - `settled`: not booked, and the money is accounted for.
 * - `unsettled`: not booked, and a needed return did not go through.
 * - `booked`: booked now, or by an earlier delivery. */
type FoundOutcome =
  | Arms<"failed" | "unpaid" | "unverifiable" | "unreadable", FoundSession>
  | Arms<"held" | "settled" | "unsettled", EngineFailure>
  | Arms<
      "booked",
      ProcessedBooking & {
        readonly result: Extract<PaymentResult, { success: true }>;
      }
    >;

/** A read carried as far as it goes: a found session becomes what it
 * amounted to, and every other read stands as the answer. */
type Settled<Read> = Exclude<Read, { kind: "found" }> | FoundOutcome;

/** What one webhook or recovery callback amounted to. The provider can also
 * give an answer nothing can use (`refused`: ask again), or say plainly that
 * the payment is not complete (`not_yet`). */
export type CallbackOutcome =
  | Arms<"refused" | "not_yet">
  | Settled<SessionRead>;

/** What one success redirect amounted to. */
export type RedirectOutcome = Settled<ReadById>;

/** One answer for each kind of outcome, each typed for the outcome of its own
 * kind. A new kind stops every table compiling until it says what it does. */
export type OutcomeAnswers<
  Outcome extends { readonly kind: string },
  Answer,
  Context,
> = {
  readonly [Kind in Outcome["kind"]]: (
    outcome: Extract<Outcome, { kind: Kind }>,
    context: Context,
  ) => Answer;
};

/** Give an outcome the answer its kind names in the table. */
export const answerOutcome = <
  Outcome extends { readonly kind: string },
  Answer,
  Context,
>(
  answers: OutcomeAnswers<Outcome, Answer, Context>,
  outcome: Outcome,
  context: Context,
): Answer => {
  const answer = answers[outcome.kind as Outcome["kind"]];
  return answer(outcome as never, context);
};

/** A paid charge the boundary cannot read is returned rather than
 * acknowledged into limbo, because the money was captured. */
const rejectedRead = async (
  rejection: SessionRejection,
): Promise<SessionRead> => {
  const receipt = await settleRejectedCharge(rejection);
  if (receipt.settled) return { kind: "rejected", receipt, rejection };
  return { kind: "rejected_unsettled", receipt, rejection };
};

const readResolved = async (
  resolved: RetrieveSessionResult,
): Promise<SessionRead> => {
  if (isSessionRejection(resolved)) return await rejectedRead(resolved);
  if (!resolved) return { kind: "unrecognised" };
  return { kind: "found", session: resolved };
};

/** What the engine's answer for a signed, readable booking amounted to. */
const processedOutcome = (
  result: PaymentResult,
  booking: ProcessedBooking,
): FoundOutcome => {
  if (result.success) return { ...booking, kind: "booked", result };
  // A transient lock, not a money answer: nobody decided anything yet.
  if (result.status === 409 && result.refunded === undefined) {
    return { ...booking, kind: "held", result };
  }
  // A return was required and did not go through. Guarded on a payment
  // reference so a session with nothing to return cannot ask forever.
  if (result.refunded === false && booking.session.paymentReference) {
    return { ...booking, kind: "unsettled", result };
  }
  return { ...booking, kind: "settled", result };
};

const classifiedOutcome = async (
  classified: SessionIntentResult,
  session: ValidatedPaymentSession,
): Promise<FoundOutcome> => {
  if (classified.kind === "unverifiable") {
    return { kind: "unverifiable", session };
  }
  if (classified.kind === "unreadable") return { kind: "unreadable", session };
  const { intent, verdict } = classified;
  const result = await processPaymentSession(session.id, {
    intent,
    session,
    verdict,
  });
  return processedOutcome(result, {
    intent,
    listingId: intent.items[0]?.e,
    session,
  });
};

/** Carry a found session as far as it goes. A declined or expired checkout
 * cannot be paid any more. An unpaid session can still carry an amount that
 * classifies as trusted, so payment is confirmed before anything is
 * classified. */
const settleFound = async (
  session: ValidatedPaymentSession,
): Promise<FoundOutcome> => {
  if (session.paymentStatus === "failed") return { kind: "failed", session };
  if (session.paymentStatus !== "paid") return { kind: "unpaid", session };
  return await classifiedOutcome(await classifySessionIntent(session), session);
};

/** Carry what the provider resolved as far as it goes. */
const settleResolved = async (
  resolved: RetrieveSessionResult,
): Promise<Settled<SessionRead>> => {
  const read = await readResolved(resolved);
  if (read.kind !== "found") return read;
  return await settleFound(read.session);
};

/**
 * Settle one webhook or recovery callback: take the session the provider
 * resolved and carry it as far as it goes, returning what it amounted to.
 *
 * This never writes an HTTP response and never reads a request, so the
 * recovery task can run exactly what the webhook runs.
 */
export const settlePaymentCallback = async (
  resolved: WebhookSessionResult,
): Promise<CallbackOutcome> => {
  if (resolved === "retry") return { kind: "refused" };
  if (resolved === "skip") return { kind: "not_yet" };
  return await settleResolved(resolved);
};

/**
 * Ask the provider that captured a payment for one checkout by its session
 * id, then run `step` on what it resolved.
 *
 * An in-flight checkout can complete, or be cancelled, after the operator
 * switched new sales off. So this asks the provider for existing payments,
 * not the new-sales gate.
 */
const stepById = async <Read>(
  step: (resolved: RetrieveSessionResult) => Promise<Read>,
  sessionId: string,
): Promise<Read | Arms<"no_provider">> => {
  const provider = await getPaymentProviderForExistingPayments();
  if (!provider) return { kind: "no_provider" };
  return await step(await provider.retrieveSession(sessionId));
};

const bySessionId = bindFirst(stepById);

/** Read the checkout a cancel redirect names. Nothing past the read runs, so
 * a cancelled checkout never books. */
export const readSessionById: (sessionId: string) => Promise<ReadById> =
  bySessionId(readResolved);

/** Settle the checkout a success redirect names, the way a webhook does. */
export const settleSessionById: (
  sessionId: string,
) => Promise<RedirectOutcome> = bySessionId(settleResolved);
