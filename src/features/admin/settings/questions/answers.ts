/**
 * Admin routes for custom questions management (owner-only)
 */

import { logActivity } from "#db/activity-log.ts";
import { pageRows, readPage } from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import type { Answer, QuestionWithAnswers } from "#db/question-types.ts";
import {
  ANSWER_AGGREGATE_FIELDS,
  type AnswerAggregateValues,
  answerAggregates,
  answerEditPart,
  getAnswerAggregateRecalculationOrNull,
  setAnswerModifier,
} from "#db/questions/aggregates.ts";
import { deleteAnswer } from "#db/questions/delete.ts";
import { answersOrder } from "#db/questions/tables.ts";
import { readExists } from "#db/read.ts";
import { orderedNameRows } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { t } from "#i18n";
import {
  createRecalculatePageRenderer,
  parseEditableAggregateForm,
  runRecalculatePost,
} from "#routes/admin/aggregate-recalculation.ts";
import {
  orderedTextChildRoutes,
  orderedTextChildWrites,
} from "#routes/admin/ordered-child-routes.ts";
import { formGuard, formPolicyFor, pageGuardFor } from "#routes/auth.ts";
import { errorRedirect, notFoundResponse } from "#routes/response.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { getFlash } from "#shared/flash-context.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { questionRecord } from "#shared/records/questions.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { aggregateRecalculatePage } from "#templates/admin/aggregate-owners.tsx";
import {
  adminAnswerDeletePage,
  adminAnswerEditPage,
} from "#templates/admin/settings/questions.tsx";
import { getAnswerAggregateFields } from "#templates/fields/aggregate.ts";
import { answerTextForm } from "./forms.ts";

/** Add, update/rename, and delete one answer with activity logs. Shared by
 *  the HTML routes and the JSON API routes. */
export const answerWrites = orderedTextChildWrites<
  "answers",
  QuestionWithAnswers,
  Answer
>({
  deleteRow: deleteAnswer,
  noun: "Answer",
  order: answersOrder,
  parentRef: (question) => `question ${question.id}`,
  scopeColumn: "questionId",
  table: tables.answers,
});

const answerModifiers = from(tables.modifiers).where({ trigger: "answer" });
const modifierOptions = orderedNameRows(answerModifiers);
const canLinkModifier = (id: number) =>
  readExists(answerModifiers.where({ id }));

const answerCrud = orderedTextChildRoutes({
  childrenOf: (question) => question.answers,
  form: answerTextForm,
  list: ORDERED_LISTS.answer,
  messagePrefix: "questions.answer",
  onEdit: async ({ child: answer, editPath, form, parent: question, text }) => {
    const rawModifierId = form.getString("modifierId");
    const modifierId = rawModifierId ? parsePositiveInt(rawModifierId) : null;
    // A blank field clears the link. A value that is not an id, or an id
    // that cannot trigger this answer, is refused, never cleared.
    const modifierRefused =
      (rawModifierId !== "" && modifierId === null) ||
      (modifierId !== null && !(await canLinkModifier(modifierId)));
    if (modifierRefused) {
      return errorRedirect(editPath, t("questions.invalid_modifier"));
    }
    const aggregates = parseEditableAggregateForm<AnswerAggregateValues>(
      form,
      getAnswerAggregateFields(),
    );
    if (!aggregates.ok) {
      return errorRedirect(editPath, aggregates.error);
    }
    const saved = await answerWrites.update(question, answer, {
      active: form.get("active") === "on",
      text,
    });
    if (!saved) return notFoundResponse();
    await setAnswerModifier(answer.id, modifierId);
    if (aggregates.input) {
      await answerAggregates.update(answer.id, aggregates.input);
    }
    return;
  },
  order: answersOrder,
  parent: questionRecord,
  // Free-text questions collect a typed value, never an answer id, so the
  // request is refused with an error, and any answer-triggered modifiers
  // never run.
  refuseAdd: (question) =>
    question.displayType === "free_text"
      ? t("questions.answers.free_text_no_options")
      : null,
  renderDelete: adminAnswerDeletePage,
  renderEdit: async (question, answer, session, error) => {
    const parts = {
      details: answerEditPart(answer.id),
      modifiers: pageRows(modifierOptions),
    };
    const { details, modifiers } = await runWithPrimaryReads(() =>
      readPage(parts),
    );
    return adminAnswerEditPage(
      question,
      answer,
      session,
      error,
      { timesSelected: details.timesSelected },
      modifiers,
      details.modifierId,
    );
  },
  writes: answerWrites,
});

type AnswerContext = { answer: Answer; question: QuestionWithAnswers };

/** Render the answer running-total recalculation page from the current,
 * freshly-snapshotted stored vs attendee-answer values. */
const renderAnswerRecalculatePage = createRecalculatePageRenderer(
  ({ answer }: AnswerContext) =>
    runWithPrimaryReads(() => getAnswerAggregateRecalculationOrNull(answer.id)),
  aggregateRecalculatePage("answer"),
);

const recalculateDestination = adminDestinationAt(
  "/admin/questions/:id/answers/:answerId/recalculate",
);

/** Handle GET /admin/questions/:id/answers/:answerId/recalculate */
const handleAnswerRecalculateGet = answerCrud.entity(
  pageGuardFor(recalculateDestination),
)(({ child: answer, parent: question }, session) => {
  const flash = getFlash();
  return renderAnswerRecalculatePage(
    { answer, question },
    session,
    flash.error,
    flash.success,
  );
});

/** Handle POST /admin/questions/:id/answers/:answerId/recalculate */
const handleAnswerRecalculatePost = answerCrud.entity(
  formGuard(formPolicyFor(recalculateDestination)),
)(({ child: answer, parent: question }, session, form, _request, params) =>
  runRecalculatePost({
    fields: ANSWER_AGGREGATE_FIELDS,
    form,
    log: () =>
      logActivity(
        `Answer '${answer.text}' selection total recalculated in question ${question.id}`,
      ),
    renderChoose: () =>
      renderAnswerRecalculatePage(
        { answer, question },
        session,
        t("aggregates.recalculate_choose"),
      ),
    reset: (selected) => answerAggregates.reset(answer.id, selected),
    successMessage: t("questions.recalculate.success"),
    successPath: answerCrud.editPath(params),
  }),
);

/** The answer routes, ready to spread into the question route table. */
export const answerRoutes = {
  ...answerCrud.routes,
  "GET /admin/questions/:id/answers/:answerId/recalculate":
    handleAnswerRecalculateGet,
  "POST /admin/questions/:id/answers/:answerId/recalculate":
    handleAnswerRecalculatePost,
};
