/**
 * The tabbed /admin/questions/:id entity page. The Overview tab carries the
 * edit form, the answers, and the listings assignment. The Actions tab holds
 * the type-the-name delete.
 */

import { getAllListings } from "#db/listings/records.ts";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import { getAnswerSelectionTotals } from "#db/questions/aggregates.ts";
import {
  getQuestionWithAnswers,
  questionListings,
} from "#db/questions/queries.ts";
import {
  customSection,
  defineEntityPage,
  deleteActionTab,
  type EntityPage,
  overviewTab,
  type SlotLoader,
  type TabDef,
} from "#routes/admin/entity-pages.ts";
import {
  type EditPanelLoader,
  editErrorRenderer,
  type RejectedEdit,
  submittedValueProps,
} from "#routes/admin/entity-write-tab.ts";
import { flatText } from "#shared/flat-text.ts";
import { questionRecord } from "#shared/records/questions.ts";
import { deleteLabelKeyOf } from "#shared/rest/record-catalog.ts";
import {
  QuestionAnswersSection,
  QuestionEditPanel,
  QuestionListingsSection,
} from "#templates/admin/question-detail.tsx";

const loadEditPanel: EditPanelLoader<QuestionWithAnswers> = (
  question,
  _ctx,
  rejected,
) =>
  Promise.resolve(
    QuestionEditPanel({ question, ...submittedValueProps(rejected) }),
  );

const loadAnswersPanel: SlotLoader<QuestionWithAnswers> = async (question) =>
  QuestionAnswersSection({
    answerCounts: await getAnswerSelectionTotals([question.id]),
    question,
  });

const loadListingsPanel: SlotLoader<QuestionWithAnswers> = async (question) => {
  const [allListings, assignedListingIds] = await Promise.all([
    getAllListings(),
    questionListings.getIds(question.id),
  ]);
  return QuestionListingsSection({
    allListings,
    assignedListingIds: new Set(assignedListingIds),
    question,
  });
};

const overview: TabDef<QuestionWithAnswers> = overviewTab([
  customSection(loadEditPanel),
  customSection(loadAnswersPanel),
  customSection(loadListingsPanel),
]);

/** The tabbed question page. */
export const questionPage: EntityPage<QuestionWithAnswers> = defineEntityPage({
  destination: "question",
  load: (id) => getQuestionWithAnswers(id),
  recordId: (question) => question.id,
  tabs: [
    overview,
    deleteActionTab(deleteLabelKeyOf(questionRecord), "questionDelete"),
  ],
  titleOf: (question) => flatText(question.text),
});

/** A refused edit answers with the whole Overview. The form keeps what the
 * person typed, and the answers and listings stay beside it. */
export const renderQuestionEditError = editErrorRenderer(
  () => questionPage,
  "",
  async (question, ctx, rejected: RejectedEdit) => (
    <>
      {await loadEditPanel(question, ctx, rejected)}
      {await loadAnswersPanel(question, ctx)}
      {await loadListingsPanel(question, ctx)}
    </>
  ),
);
