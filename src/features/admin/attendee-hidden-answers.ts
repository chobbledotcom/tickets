/** The delete takes only answers that still have the text that the operator
 * saw and are still hidden. */

import { logActivity } from "#db/activity-log.ts";
import {
  type ConfirmedAnswer,
  deleteHiddenLineAnswers,
} from "#db/questions/attendee-answers/hidden.ts";
import { t } from "#i18n";
import { loadHiddenLineAnswerRows } from "#routes/admin/attendee-line-answers.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { adminRedirect, errorRedirect } from "#routes/response.ts";
import type { FormParams } from "#shared/form-data.ts";
import { isPositiveSafeInteger } from "#shared/validation/number.ts";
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

/** The stored row and text IDs from the confirmation page. */
const confirmedAnswersOrNull = (form: FormParams): ConfirmedAnswer[] | null => {
  const values = form.getString("answer_ids").split(",");
  const answers = values.map((value) => value.split(":").map(Number));
  return answers.every(isAnswerPair) ? answers : null;
};

const isAnswerPair = (pair: number[]): pair is ConfirmedAnswer =>
  pair.length === 2 && pair.every(isPositiveSafeInteger);

/** Only the page reads the hidden answers. The POST takes the answers that
 * the page sent. */
const handleHiddenAnswersGet = attendeeActions[ACTION].page(
  PATTERN,
  async ({ attendee }) => {
    const hiddenAnswers = await loadHiddenLineAnswerRows(attendee.id);
    return hiddenAnswers.length === 0
      ? {
          reason: t("attendee_warnings.no_hidden_answers"),
          render: adminNoHiddenAnswersPage,
        }
      : {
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
        `Attendee '${attendee.name}': answers for tickets that are no longer booked deleted`,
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
