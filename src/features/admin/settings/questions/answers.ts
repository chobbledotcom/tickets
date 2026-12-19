/**
 * Admin routes for custom questions management (owner-only)
 */

import { logActivity } from "#db/activity-log.ts";
import { getAllModifiers } from "#db/modifiers.ts";
import type { Answer, QuestionWithAnswers } from "#db/question-types.ts";
import {
  ANSWER_AGGREGATE_FIELDS,
  type AnswerAggregateValues,
  answerAggregates,
  getAnswerAggregateRecalculation,
  getAnswerModifierId,
  setAnswerModifier,
} from "#db/questions/aggregates.ts";
import { deleteAnswer } from "#db/questions/delete.ts";
import { getQuestionWithAnswers } from "#db/questions/queries.ts";
import { answersOrder } from "#db/questions/tables.ts";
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
import { errorRedirect } from "#routes/response.ts";
import { formGuardAt, pageGuardAt } from "#routes/route-gates.ts";
import { getFlash } from "#shared/flash-context.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { siteFeatures } from "#shared/site-features.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { aggregateRecalculatePage } from "#templates/admin/aggregate-owners.tsx";
import {
  adminAnswerDeletePage,
  adminAnswerEditPage,
} from "#templates/admin/settings/questions.tsx";
import { getAnswerAggregateFields } from "#templates/fields/aggregate.ts";
import type { NamedRecord } from "#types";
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

/** The "answer"-trigger modifiers an answer can be linked to, as the lightweight
 * {id, name} options the edit page's selector renders. Only "answer"-triggered
 * modifiers apply when a buyer picks an answer, so the others are filtered out. */
const answerTriggerModifiers = async (): Promise<NamedRecord[]> =>
  (await getAllModifiers())
    .filter((m) => m.trigger === "answer")
    .map((m) => ({ id: m.id, name: m.name }));

const answerCrud = orderedTextChildRoutes({
  childrenOf: (question) => question.answers,
  form: answerTextForm,
  list: ORDERED_LISTS.answer,
  loadParent: getQuestionWithAnswers,
  messagePrefix: "questions.answer",
  onEdit: async ({ child: answer, editPath, form, parent: question, text }) => {
    const modifiersOn = siteFeatures().modifiers;
    const rawModifierId = form.getString("modifierId");
    const modifierId =
      modifiersOn && rawModifierId ? parsePositiveInt(rawModifierId) : null;
    // A blank field clears the link. A value that is not an id, or an id
    // that cannot trigger this answer, is refused, never cleared. When
    // Modifiers is off, any non-empty modifier id is refused and stored links
    // stay untouched.
    const modifierRefused =
      (rawModifierId !== "" && modifierId === null) ||
      (modifierId !== null &&
        !(await answerTriggerModifiers()).some((m) => m.id === modifierId));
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
    await answerWrites.update(question, answer, {
      active: form.get("active") === "on",
      text,
    });
    if (modifiersOn) {
      await setAnswerModifier(answer.id, modifierId);
    }
    if (aggregates.input) {
      await answerAggregates.update(answer.id, aggregates.input);
    }
    return;
  },
  order: answersOrder,
  // Free-text questions collect a typed value, never an answer id, so the
  // request is refused with an error, and any answer-triggered modifiers
  // never run.
  refuseAdd: (question) =>
    question.displayType === "free_text"
      ? t("questions.answers.free_text_no_options")
      : null,
  renderDelete: adminAnswerDeletePage,
  renderEdit: async (question, answer, session, error) => {
    const modifiersOn = siteFeatures().modifiers;
    const [aggregateRecalculation, modifiers, modifierId] = await Promise.all([
      getAnswerAggregateRecalculation(answer.id),
      modifiersOn ? answerTriggerModifiers() : null,
      modifiersOn ? getAnswerModifierId(answer.id) : null,
    ]);
    return adminAnswerEditPage(
      question,
      answer,
      session,
      error,
      aggregateRecalculation,
      modifiers,
      modifierId,
    );
  },
  writes: answerWrites,
});

type AnswerContext = { answer: Answer; question: QuestionWithAnswers };

/** Render the answer running-total recalculation page from the current,
 * freshly-snapshotted stored vs attendee-answer values. */
const renderAnswerRecalculatePage = createRecalculatePageRenderer(
  ({ answer }: AnswerContext) => getAnswerAggregateRecalculation(answer.id),
  aggregateRecalculatePage("answer"),
);

const RECALCULATE_PATTERN =
  "/admin/questions/:id/answers/:answerId/recalculate";

/** Handle GET /admin/questions/:id/answers/:answerId/recalculate */
const handleAnswerRecalculateGet = answerCrud.entity(
  pageGuardAt(RECALCULATE_PATTERN),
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
  formGuardAt(RECALCULATE_PATTERN),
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
