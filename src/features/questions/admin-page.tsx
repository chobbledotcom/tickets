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
  questionListings,
  questionWithAnswersPart,
} from "#db/questions/queries.ts";
import {
  customSection,
  defineEntityPage,
  deleteActionTab,
  type EntityPage,
  overviewTab,
} from "#features/admin/entity-pages.ts";
import {
  type EditPanelLoader,
  editErrorRenderer,
  submittedValueProps,
} from "#features/admin/entity-write-tab.ts";
import { flatText } from "#shared/flat-text.ts";
import {
  QuestionAnswersSection,
  QuestionEditPanel,
  QuestionListingsSection,
} from "./detail-templates.tsx";

const loadOverview: EditPanelLoader<QuestionWithAnswers> = async (
  question,
  ctx,
  rejected,
) => {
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
        surface={ctx.surface}
      />
    </>
  );
};

/** The tabbed question page. */
export const questionPage: EntityPage<QuestionWithAnswers> = defineEntityPage({
  destination: "question",
  entityPart: questionWithAnswersPart,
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
