/**
 * Admin routes for custom questions management (owner-only). The question
 * record owns the write rule and the audience. The answer surfaces stay
 * child routes.
 */

import { logActivity } from "#db/activity-log.ts";
import {
  requireQuestionAnswerLevel,
  requireQuestionDisplayType,
} from "#db/question-types.ts";
import {
  getAllQuestionsWithAnswers,
  getQuestionWithAnswers,
  listingQuestions,
  loadQuestionList,
  questionListings,
} from "#db/questions/queries.ts";
import { questionsOrder } from "#db/questions/tables.ts";
import { records } from "#db/record-table.ts";
import { writeRowInTransaction } from "#db/row-write.ts";
import { createListingChoicePost } from "#features/admin/listing-choice-post.ts";
import {
  defineAdminRoutes,
  recordRoutes,
} from "#features/admin/route-tables.ts";
import { entityFormById } from "#features/entity.ts";
import { notFoundResponse, redirect } from "#features/response.ts";
import { t } from "#i18n";
import { getFlash } from "#shared/flash-context.ts";
import { flatField } from "#shared/flat-text.ts";
import { orderedListRoutes } from "#shared/ordered-list-routes.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { questionRecord } from "#shared/records/questions.ts";
import { listWith } from "#shared/rest/record-list.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import {
  defineRecordPages,
  formFields,
} from "#templates/admin/resource-pages.tsx";
import {
  adminQuestionDeletePage,
  adminQuestionsPage,
} from "#templates/admin/settings/questions.tsx";
import { questionPage, renderQuestionEditError } from "./question-page.tsx";
import { answerRoutes } from "./questions/answers.ts";
import { getQuestionTextForm } from "./questions/forms.ts";

const pages = recordPages(questionRecord, {
  form: getQuestionTextForm(),
  identifier: flatField("text"),
  renderDelete: adminQuestionDeletePage,
  renderEditError: renderQuestionEditError,
  renderList: listWith(loadQuestionList, (rows, session) =>
    adminQuestionsPage(rows, session, getFlash().error),
  ),
  renderNew: defineRecordPages(questionRecord, {
    renderFields: formFields(getQuestionTextForm),
  }).newPage,
  toInput: ({ answerLevel, displayType, text }) => ({
    // A form that never names a level asks once for the booking.
    answerLevel: answerLevel
      ? requireQuestionAnswerLevel(answerLevel)
      : undefined,
    displayType: requireQuestionDisplayType(displayType),
    text,
  }),
});

/** Handle POST /admin/questions/:id/listings (assign question to listings) */
const handleQuestionListings = entityFormById(
  "/admin/questions/:id/listings",
  async (id, _session, form) => {
    const question = await getQuestionWithAnswers(id);
    if (!question) return notFoundResponse();
    const assignAll = form.get("assignAll") === "on";
    const listingIds = form.getNumberArray("listingIds");
    await writeRowInTransaction(
      await records.questions.updateStatement(id, { assignAll }),
      id,
      (tx) => questionListings.setIdsTx(tx, id, listingIds),
    );
    await logActivity(
      assignAll
        ? `Question '${question.text}' assigned to all listings`
        : `Question '${question.text}' assigned to ${listingIds.length} listing${
            listingIds.length !== 1 ? "s" : ""
          }`,
    );
    return redirect(
      `/admin/questions/${id}`,
      t("questions.listings_updated"),
      true,
    );
  },
);

const questionOrder = orderedListRoutes(ORDERED_LISTS.question, {
  order: questionsOrder,
  rows: () => getAllQuestionsWithAnswers(),
});

const handleListingQuestionsPost = createListingChoicePost({
  feature: "questions",
  fieldName: "questionIds",
  label: "Questions",
  noun: "question",
  pattern: "/admin/listing/:id/questions",
  saveIds: listingQuestions.setIdsTx,
  tab: "questions",
});

/** Questions routes */
export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(questionRecord, pages, questionPage),
  ...answerRoutes,
  "POST /admin/listing/:id/questions": handleListingQuestionsPost,
  "POST /admin/questions/:id/listings": handleQuestionListings,
  ...questionOrder,
});
