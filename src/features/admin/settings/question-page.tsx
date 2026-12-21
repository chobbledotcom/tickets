/**
 * The tabbed /admin/questions/:id entity page. The Overview tab carries the
 * edit form, the answers, and the listings assignment. The Actions tab holds
 * the type-the-name delete.
 */

import { choicePart } from "#db/choice-part.ts";
import { readPage } from "#db/fill-together.ts";
import { listingOptionsPart } from "#db/listings/catalog.ts";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import { answerSelectionTotalsPart } from "#db/questions/aggregates.ts";
import {
  getQuestionWithAnswers,
  questionListings,
} from "#db/questions/queries.ts";
import { tables } from "#db/select/tables.ts";
import {
  customSection,
  defineEntityPage,
  deleteActionTab,
  type EntityPage,
  overviewTab,
} from "#routes/admin/entity-pages.ts";
import {
  type EditPanelLoader,
  editErrorRenderer,
  submittedValueProps,
} from "#routes/admin/entity-write-tab.ts";
import { flatText } from "#shared/flat-text.ts";
import { reviewEdit } from "#shared/rest/review-edit.ts";
import {
  QuestionAnswersSection,
  QuestionEditPanel,
  QuestionListingsSection,
} from "#templates/admin/settings/question-detail.tsx";

const loadOverview: EditPanelLoader<QuestionWithAnswers> = async (
  question,
  ctx,
  rejected,
) => {
  reviewEdit(ctx.tabHref("edit"), tables.questions, question);
  const { answerCounts, listings } = await readPage({
    answerCounts: answerSelectionTotalsPart(
      question.answers.length ? [question.id] : [],
    ),
    listings: choicePart({
      options: listingOptionsPart(),
      selected: questionListings.idsPart(question.id),
    }),
  });
  return (
    <>
      <QuestionEditPanel
        question={question}
        {...submittedValueProps(rejected)}
      />
      <QuestionAnswersSection answerCounts={answerCounts} question={question} />
      <QuestionListingsSection
        allListings={listings.options}
        assignedListingIds={new Set(listings.selected)}
        question={question}
      />
    </>
  );
};

/** The tabbed question page. */
export const questionPage: EntityPage<QuestionWithAnswers> = defineEntityPage({
  destination: "question",
  load: (id) => getQuestionWithAnswers(id),
  tabs: [
    overviewTab([customSection(loadOverview)]),
    deleteActionTab("questions.delete.submit", "questionDelete"),
  ],
  titleOf: (question) => flatText(question.text),
});

/** A refused edit answers with the whole Overview. The form keeps what the
 * person typed, and the answers and listings stay beside it. */
export const renderQuestionEditError = editErrorRenderer(
  () => questionPage,
  "",
  loadOverview,
);
