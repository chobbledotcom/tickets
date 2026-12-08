// effects: pure
/**
 * Shared question-text rendering. Simple text sits inside a `<label>` so
 * clicking focuses the control. Complex text renders in a `<div class="prose">`
 * block above the control.
 */

import type { QuestionWithAnswers } from "#db/question-types.ts";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { isSimpleMarkdown, renderMarkdown } from "#shared/markdown.ts";

/**
 * Stable id for a question's rendered prose block. A complex-markdown question
 * renders its text outside a `<label>`, so the control (or radio fieldset)
 * points its `aria-labelledby` at this id to stay named for assistive tech.
 */
const questionProseId = (q: QuestionWithAnswers): string =>
  `question-${q.id}-prose`;

/** The prose-HTML for a complex question text, wrapped in a styling div that
 * carries the id its control references via `aria-labelledby`. The render
 * resolves the question text's img#N references through the request's
 * page-image slot. */
const questionProse = (q: QuestionWithAnswers): string =>
  `<div class="prose" id="${questionProseId(q)}">${renderMarkdown(q.text)}</div>`;

/**
 * True when the question text is simple enough to label a control inline
 * (plain text in a single paragraph — no bold, links, lists, etc.).
 */
export const hasSimpleQuestionText = (q: QuestionWithAnswers): boolean =>
  isSimpleMarkdown(q.text);

/**
 * The question text rendered as JSX-embeddable content: the raw text (auto-
 * escaped by JSX) when simple, or a prose div (Raw HTML) when complex.
 */
export const questionTextContent = (q: QuestionWithAnswers): Child =>
  hasSimpleQuestionText(q) ? q.text : <Raw html={questionProse(q)} />;

/** What both question wrappers receive: the question and its listing scope. */
type QuestionWrapArgs = {
  listingIds?: string | undefined;
  q: QuestionWithAnswers;
};

/**
 * Wrap a single-control question (free-text input or select). The control is a
 * factory so the wrapper names it correctly in both layouts. Simple markdown
 * sits inside a `<label>`, which focuses and names the control implicitly.
 * Complex prose renders in a `<div class="prose">` above the control inside a
 * `<div>`. The control receives that prose id as `aria-labelledby` for
 * assistive tech. Both carry `.custom-question` (plus any `data-listing-ids`)
 * for the visibility script.
 */
export const questionWrapper = (
  { listingIds, q }: QuestionWrapArgs,
  control: (labelledBy?: string) => JSX.Element,
): JSX.Element =>
  hasSimpleQuestionText(q) ? (
    <label class="custom-question" data-listing-ids={listingIds}>
      {q.text}
      {control()}
    </label>
  ) : (
    <div class="custom-question" data-listing-ids={listingIds}>
      <Raw html={questionProse(q)} />
      {control(questionProseId(q))}
    </div>
  );

/**
 * Wrap a multi-control question (radio answers) in a fieldset. Simple question
 * text becomes a `<legend>`. Complex markdown renders as prose before the
 * controls and names the fieldset via `aria-labelledby`.
 */
export const questionFieldset = (
  { listingIds, q }: QuestionWrapArgs,
  controls: JSX.Element[],
): JSX.Element =>
  hasSimpleQuestionText(q) ? (
    <fieldset class="custom-question" data-listing-ids={listingIds}>
      <legend>{q.text}</legend>
      {controls}
    </fieldset>
  ) : (
    <fieldset
      aria-labelledby={questionProseId(q)}
      class="custom-question"
      data-listing-ids={listingIds}
    >
      {questionTextContent(q)}
      {controls}
    </fieldset>
  );
