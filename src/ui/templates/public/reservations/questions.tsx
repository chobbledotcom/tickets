// effects: pure
/** Custom question rendering for the booking form. A question control is emitted
 * for each answerable question, with the buyer's submitted value restored on a
 * validation re-render. */

import type { QuestionWithAnswers } from "#db/question-types.ts";
import { asksEachLine, linesAskedBy } from "#db/questions/line-answers.ts";
import type { QuestionListingMap } from "#db/questions/queries.ts";
import { t } from "#i18n";
import { savedFormValue } from "#shared/forms/saved-data.ts";
import { questionControl } from "#templates/components/question-controls.tsx";
import { type PageLine, renderLineQuestion } from "./line-questions.tsx";

/** Render one question control. `required` is the HTML constraint: page listings
 * emit required controls. Folded child questions render non-required because
 * the server enforces requiredness only for the selected child. `listingIds`
 * (when present) lets the visibility script show or hide controls.
 *
 * Question text can contain markdown. Simple single-paragraph text embeds
 * inside `<label>` or `<legend>` so clicking focuses the control. Complex
 * markdown renders in `<div class="prose">` before the control. The wrapper
 * becomes a `<div>` (or drops the legend) so long prose is not trapped inside
 * a label. */
export const renderQuestion = (
  q: QuestionWithAnswers,
  required: boolean,
  listingIds?: string,
): JSX.Element => {
  const answered = savedFormValue(`question${q.id}`);
  return questionControl(q, {
    isChosen: (answerId) => answered === String(answerId),
    listingIds,
    options: q.answers.filter((a) => a.active),
    placeholder: t("public.ticket.select_answer_placeholder"),
    required,
    textValue: answered,
  });
};

/** A choice question with all answers deactivated has nothing selectable.
 * Drop it instead of rendering a required control a buyer cannot satisfy. The
 * parser also treats it as not applicable. */
export const answerableQuestion = (q: QuestionWithAnswers): boolean =>
  q.displayType === "free_text" || q.answers.some((a) => a.active);

/** Render the custom question fields. A `questionListingMap` adds data-listing-ids
 * so JS can show/hide questions based on selected listing quantities. A
 * question that asks once for each listing shows a field under each of the
 * `lines` it asks. Only such a question reads `lines`, so a page without one
 * never builds them. */
export const renderQuestions = (
  questions: QuestionWithAnswers[],
  questionListingMap?: QuestionListingMap,
  lines: () => readonly PageLine[] = () => [],
): JSX.Element => (
  <>
    {questions
      .filter(answerableQuestion)
      .map((q) =>
        asksEachLine(q)
          ? renderLineQuestion(
              q,
              linesAskedBy(lines(), questionListingMap?.get(q.id)),
            )
          : renderQuestion(q, true, questionListingMap?.get(q.id)?.join(" ")),
      )}
  </>
);
