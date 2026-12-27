/**
 * The answers to a paid session whose sealed order cannot be read, as one
 * table. Each row is a place the session stands. Each column is a surface
 * that answers it. A new standing or a new surface is then a compile error
 * until every cell says what happens.
 *
 * The cancel page is not a column: it answers an unpaid checkout, which is
 * open whatever the table says. The rejected-charge paths are not a column
 * either: a malformed charge names no amount to report, and the
 * malformed-charge refund decides its money.
 */

import type { CallbackOutcome } from "#features/api/payment-callback.ts";
import { formatPaymentError } from "#features/api/payment-processing/index.ts";
import {
  type LostOrderReason,
  reportLostOrder,
} from "#features/api/payment-processing/lost-order.ts";
import { requireSignedListingId } from "#features/api/payment-processing/metadata.ts";
import type { SessionStanding } from "#features/api/payment-processing/session-standing.ts";
import type { PaymentFailureResult } from "#features/api/webhook-types.ts";
import { paymentErrorResponse } from "#features/payment-response.ts";
import { publicPageResponse } from "#features/response.ts";
import { t } from "#i18n";
import type { ValidatedPaymentSession } from "#shared/payments.ts";
import { successPage } from "#templates/payment.tsx";

type StandingKind = SessionStanding["kind"];

/** Where a session with no readable order stands. A handled session carries
 * the answer that its replay gives, after any refund work it still owed. */
export type OrderStanding =
  | Exclude<SessionStanding, { kind: "handled" }>
  | { kind: "handled"; answer: PaymentFailureResult };

/** A paid session of ours whose order cannot be read, and where it stands. */
export type MissingOrder<Kind extends StandingKind = StandingKind> = {
  readonly reason: LostOrderReason;
  readonly session: ValidatedPaymentSession;
  readonly standing: Extract<OrderStanding, { kind: Kind }>;
};

/** What the return page needs from its caller: the refusal page that carries
 * the staff diagnostics of the request. */
type ReturnPageTools = {
  readonly refuse: (message: string, status: number) => Promise<Response>;
};

/** What the provider callback answers for one standing. The session fills in
 * the rest of the outcome. */
type CallbackShape =
  | { readonly kind: "unreadable" }
  | {
      readonly kind: "held" | "settled";
      readonly result: PaymentFailureResult;
    };

/** The provider callback's answer for one standing: the outcome, and whether
 * the admin must be told of a lost order first. */
export type CallbackAnswer = {
  readonly outcome: CallbackShape;
  readonly reportsLostOrder: boolean;
};

type AnswerTable = {
  readonly [Kind in StandingKind]: {
    readonly callback: CallbackAnswer;
    readonly returnPage: (
      missing: MissingOrder<Kind>,
      tools: ReturnPageTools,
    ) => Promise<Response>;
  };
};

/** A settled session's callback: acknowledged, with the standing in the log. */
const settledCallback = (detail: string): CallbackAnswer => ({
  outcome: {
    kind: "settled",
    result: {
      detail,
      error: "This payment has already been processed.",
      success: false,
    },
  },
  reportsLostOrder: false,
});

/** Tell the admin of the lost order. The note and the activity line land
 * once for the session, however often a surface asks. */
const raiseLostOrder = ({
  reason,
  session,
}: Pick<MissingOrder, "reason" | "session">): Promise<void> =>
  reportLostOrder(session, reason);

const MISSING_ORDER_ANSWERS: AnswerTable = {
  booked: {
    callback: settledCallback(
      "Session already booked, and its sealed order was pruned",
    ),
    returnPage: () =>
      publicPageResponse(() =>
        successPage({ paid: true, thankYouUrl: "", ticketUrl: null }),
      ),
  },
  handled: {
    callback: settledCallback(
      "Session already ended with a final outcome, and its sealed order was pruned",
    ),
    returnPage: ({ standing: { answer } }) =>
      paymentErrorResponse(formatPaymentError(answer), answer.status),
  },
  open: {
    callback: { outcome: { kind: "unreadable" }, reportsLostOrder: true },
    returnPage: async (missing, tools) => {
      await raiseLostOrder(missing);
      return tools.refuse(t("payment.error.verification_failed"), 503);
    },
  },
  recorded: {
    callback: settledCallback(
      "Session already settled, as its ledger legs or its receipt show",
    ),
    returnPage: () =>
      paymentErrorResponse(t("payment.error.already_handled"), 200),
  },
  reserved: {
    callback: {
      outcome: {
        kind: "held",
        result: {
          detail: "Another delivery holds the session",
          error:
            "Payment is being processed. Please wait a moment and refresh.",
          success: false,
        },
      },
      reportsLostOrder: false,
    },
    returnPage: (_missing, tools) =>
      tools.refuse(t("payment.error.being_processed"), 409),
  },
};

/** The table row for a session's standing. The kind picks the row, so each
 * cell sees the standing it was written for. */
const rowFor = <Kind extends StandingKind>(
  missing: MissingOrder<Kind>,
): AnswerTable[Kind] => MISSING_ORDER_ANSWERS[missing.standing.kind];

/** What the provider callback answers for a standing. */
export const callbackAnswerFor = (kind: StandingKind): CallbackAnswer =>
  MISSING_ORDER_ANSWERS[kind].callback;

/** The provider callback's answer to a session with no readable order. */
export const missingOrderCallback = async (
  missing: MissingOrder,
): Promise<CallbackOutcome> => {
  const { outcome, reportsLostOrder } = callbackAnswerFor(
    missing.standing.kind,
  );
  if (reportsLostOrder) await raiseLostOrder(missing);
  const { session } = missing;
  if (outcome.kind === "unreadable") return { kind: "unreadable", session };
  const { kind, result } = outcome;
  return { kind, listingId: requireSignedListingId(session), result, session };
};

/** The buyer's return page answer to a session with no readable order. */
export const missingOrderReturnPage = <Kind extends StandingKind>(
  missing: MissingOrder<Kind>,
  tools: ReturnPageTools,
): Promise<Response> => rowFor(missing).returnPage(missing, tools);
