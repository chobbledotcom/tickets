/** The delete takes only answers that still have the text that the operator
 * saw and are still hidden. */

import { logActivity } from "#db/activity-log.ts";
import { readPart } from "#db/fill-together.ts";
import { sealedLineAnswersPart } from "#db/questions/attendee-answers/at-booking.ts";
import {
  type ConfirmedAnswer,
  deleteHiddenLineAnswers,
} from "#db/questions/attendee-answers/hidden.ts";
import { namedLineAnswersPart } from "#db/questions/attendee-answers/names.ts";
import { buildLineAnswerRows } from "#features/admin/attendee-line-answers.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { adminRedirect, errorRedirect } from "#features/response.ts";
import { isNotNullish } from "#fp";
import { t } from "#i18n";
import type { FormParams } from "#shared/form-data.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  adminHiddenAnswersPage,
  adminNoHiddenAnswersPage,
} from "#templates/admin/attendees/hidden-answers-confirm.tsx";
import {
  attendeeActions,
  attendeeActionUrlWithReturn,
} from "./attendees-route-helpers.ts";

const ACTION = "delete-hidden-answers";

const PATTERN = "/admin/attendees/:attendeeId/delete-hidden-answers";

/** A stored id: a whole number from 1, short enough to stay exact. */
const ID = "[1-9]\\d{0,14}";

/** One confirmed answer: its line, question and ticket (from 0), then its
 * current text, which is empty when only the original was left. */
const CONFIRMED_ANSWER = new RegExp(`^(${ID}):(${ID}):(\\d{1,15}):(${ID})?$`);

const toConfirmedAnswer = ([
  ,
  bookingRowId,
  questionId,
  unitIndex,
  stringId,
]: RegExpExecArray): ConfirmedAnswer => [
  Number(bookingRowId),
  Number(questionId),
  Number(unitIndex),
  stringId === undefined ? null : Number(stringId),
];

/** The answers from the confirmation page, or null when one is not valid. */
const confirmedAnswersOrNull = (form: FormParams): ConfirmedAnswer[] | null => {
  const matches = form
    .getString("answer_ids")
    .split(",")
    .map((value) => CONFIRMED_ANSWER.exec(value));
  return matches.every(isNotNullish) ? matches.map(toConfirmedAnswer) : null;
};

/** Only the page reads the hidden answers. The POST takes the answers that
 * the page sent. */
const handleHiddenAnswersGet = attendeeActions[ACTION].page(
  PATTERN,
  (id) => sealedLineAnswersPart(id, "hidden"),
  async (_data, rows) => {
    if (!rows.length) {
      return {
        reason: t("attendee_warnings.no_hidden_answers"),
        render: adminNoHiddenAnswersPage,
      };
    }
    const key = await requireRequestPrivateKey();
    const { answers, names } = await readPart(
      namedLineAnswersPart(rows, new Map(), key),
    );
    const hiddenAnswers = buildLineAnswerRows(answers, names);
    return {
      reason: null,
      render: (data, ...page) =>
        adminHiddenAnswersPage({ ...data, hiddenAnswers }, ...page),
    };
  },
);

const handleHiddenAnswersPost = attendeeActions[ACTION].verified(
  PATTERN,
  undefined,
  async ({ attendee }, form) => {
    const answers = confirmedAnswersOrNull(form);
    if (answers === null) {
      return errorRedirect(
        attendeeActionUrlWithReturn(
          attendee.id,
          ACTION,
          form.getString("returnUrl"),
        ),
        t("attendee_warnings.answer_ids_invalid"),
      );
    }
    const deleted = await deleteHiddenLineAnswers(attendee.id, answers);
    if (deleted > 0) {
      await logActivity(
        `Customer '${attendee.name}': answers for items that are no longer in the order deleted`,
        null,
        attendee.id,
      );
    }
    return adminRedirect(
      "attendee",
      { attendeeId: attendee.id },
      t(
        deleted > 0
          ? "attendee_warnings.hidden_answers_deleted"
          : "attendee_warnings.nothing_deleted",
      ),
      deleted > 0,
      { form },
    );
  },
);

export const hiddenAnswerHandlers = defineAdminRoutes({
  "GET /admin/attendees/:attendeeId/delete-hidden-answers":
    handleHiddenAnswersGet,
  "POST /admin/attendees/:attendeeId/delete-hidden-answers":
    handleHiddenAnswersPost,
});
