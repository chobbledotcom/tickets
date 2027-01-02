/**
 * Ticket form parsing and validation utilities
 */

import { bookingError } from "#booking/form.ts";
import type { TicketListing } from "#booking/model.ts";
import { quantityFieldName } from "#booking/tree.ts";
import type {
  LineTextAnswer,
  ListingAnswerMaps,
  TextAnswer,
} from "#db/question-types.ts";
import type { QuestionListingMap } from "#db/questions/queries.ts";
import { errorRedirect, htmlResponse } from "#features/http/response.ts";
import type { AddOnOption } from "#features/modifiers/resolve-db.ts";
import { ticketPage } from "#features/public/reservations/ticket-page.tsx";
import { filter, groupToMap, map } from "#fp";
import { t } from "#i18n";
import { countsPerDate } from "#shared/capacity/rules.ts";
import type { FormParams } from "#shared/forms/data.ts";
import { requireValue } from "#shared/required-value.ts";
import { parseNonNegativeInt } from "#shared/validation/number.ts";
import type { ListingQty, TicketCtx } from "./types.ts";

/** Parse a quantity value from a raw string, lifting a too-small count to
 * `minDefault`. A count above a surface's ceiling is refused by
 * `validateFormState`, never clamped here. */
export const parseQuantityValue = (raw: string, minDefault = 1): number => {
  const quantity = parseNonNegativeInt(raw);
  if (quantity === null || quantity < minDefault) return minDefault;
  return quantity;
};

/** The answers a submission gave, with the questions and listings they belong
 * to. Built once by `prepareOrder` and read by every answer-handling step. */
export type AnswerInfo = {
  activeQuestions: TicketCtx["questions"];
  answerIds: number[];
  lineTextAnswers: LineTextAnswer[];
  textAnswers: TextAnswer[];
  selectedListingIds: Set<number>;
};

/** Makes a collector that files each (question, value) pair under every
 * selected listing the question applies to. A question with no listing applies
 * to all of them. Buckets are keyed by `String(listingId)`. */
const collectValuesByListing =
  (questionListingMap: QuestionListingMap, selectedListingIds: Set<number>) =>
  <T>(pairs: (readonly [number, T])[]): Record<string, T[]> => {
    const entries = pairs.flatMap(([questionId, value]) =>
      (questionListingMap.get(questionId) ?? [...selectedListingIds])
        .filter((listingId) => selectedListingIds.has(listingId))
        .map((listingId) => [String(listingId), value] as const),
    );
    return Object.fromEntries(
      groupToMap(
        ([key]: readonly [string, T]) => key,
        ([, value]: readonly [string, T]) => value,
      )(entries),
    );
  };

/** Pairs each answered choice question with its chosen answer id. Skips the
 * same questions as parseQuestionAnswers so the ids stay aligned. Free-text
 * questions and choice questions with only deactivated answers have no id. */
const answeredQuestionPairs = (
  info: AnswerInfo,
): (readonly [number, number])[] =>
  info.activeQuestions
    .filter(
      (question) =>
        question.displayType !== "free_text" &&
        question.answers.some((a) => a.active),
    )
    .map(
      (question, index) =>
        [
          question.id,
          requireValue(
            info.answerIds[index],
            `Missing answer id for question ${question.id}`,
          ),
        ] as const,
    );

export const listingAnswerMaps = (
  info: AnswerInfo,
  questionListingMap: QuestionListingMap,
): ListingAnswerMaps => {
  const collect = collectValuesByListing(
    questionListingMap,
    info.selectedListingIds,
  );
  return {
    answerIds: collect(answeredQuestionPairs(info)),
    lineTextAnswers: info.lineTextAnswers,
    textAnswers: collect(
      info.textAnswers.map((answer) => [answer.questionId, answer] as const),
    ),
  };
};

export type PageDateResolution =
  | { ok: true; date: string | null }
  | { ok: false; error: string; status: 400 | 409 };

export const resolvePageDate = (
  dates: string[],
  submitted: string | null,
  selected: readonly ListingQty[],
): PageDateResolution => {
  if (dates.length === 0) {
    return selected.some(({ listing }) => countsPerDate(listing.listingType))
      ? { error: t("public.ticket.no_dates_available"), ok: false, status: 409 }
      : { date: null, ok: true };
  }
  return submitted && dates.includes(submitted)
    ? { date: submitted, ok: true }
    : { error: bookingError.invalidDate, ok: false, status: 400 };
};

/** Render ticket HTML (CSRF token auto-embedded by CsrfForm) */
export const renderTicketPage = (ctx: TicketCtx, error?: string) =>
  ticketPage({
    ...ctx,
    ...(ctx.reviews === undefined ? {} : { reviews: ctx.reviews }),
    // A renewal page prices its tier counts by months per unit, not tickets.
    ...(ctx.siteToken !== undefined ? { renewal: true } : {}),
    ...(error !== undefined ? { error } : {}),
  });

/** Ticket response builder */
export const ticketResponse =
  (ctx: TicketCtx) =>
  (error?: string, status = 200) =>
    htmlResponse(renderTicketPage(ctx, error), status);

/** Ticket form error redirect (PRG). `redirect()` stashes the submitted form
 * and refills it on the follow-up GET. Contact fields use renderFields and
 * booking controls use savedFormValue, so visitors keep their input. */
export const ticketFormErrorResponse = (ctx: TicketCtx) => {
  const url = ctx.actionUrl ?? `/ticket/${ctx.slugs.join("+")}`;
  return (error: string) => errorRedirect(url, error);
};

/** The positive quantities the form holds for these fields, keyed by the
 * record each field names. A blank or zero field is left out. */
const positiveQuantities = (
  form: FormParams,
  entries: readonly { field: string; id: number }[],
): Map<number, number> =>
  new Map(
    entries.flatMap(({ field, id }) => {
      const quantity = parseQuantityValue(form.get(field) || "0", 0);
      return quantity > 0 ? [[id, quantity] as const] : [];
    }),
  );

/** Parse quantity values from ticket form */
export const parseQuantities = (
  form: FormParams,
  listings: TicketListing[],
): Map<number, number> =>
  positiveQuantities(
    form,
    filter(({ isSoldOut, isClosed }: TicketListing) => !isSoldOut && !isClosed)(
      listings,
    ).map(({ listing }) => ({
      field: quantityFieldName(listing.id),
      id: listing.id,
    })),
  );

/** Filter listings to those with selected quantity, returning listing and quantity */
export const listingsWithQuantity = (
  listings: TicketListing[],
  quantities: Map<number, number>,
): ListingQty[] => {
  const withQty: ListingQty[] = map(({ listing }: TicketListing) => ({
    listing,
    qty: quantities.get(listing.id) ?? 0,
  }))(listings);
  return filter(({ qty }: ListingQty) => qty > 0)(withQty);
};

export const parseAddOnSelections = (
  form: FormParams,
  addOns: AddOnOption[],
): Map<number, number> =>
  positiveQuantities(
    form,
    addOns.map((addOn) => ({ field: `addon${addOn.id}`, id: addOn.id })),
  );
