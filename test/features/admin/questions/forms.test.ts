import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { ensureMessageGroups } from "#i18n";
import { expectIncludesAll } from "#test-utils/assertions.ts";

// The question form renders catalog copy, so its groups must be loaded
// before it renders — as the area loader
// guarantees in production.
await ensureMessageGroups(["common", "questions"]);
const { answerTextForm, getQuestionTextForm } = await import(
  "#features/admin/settings/questions/forms.ts"
);

// Focused rendering coverage for the two question/answer forms, kept in its own
// small file so mutation runs over questions.ts only have to execute these
// cases (not the whole admin-questions template suite) per mutant.
describe("question/answer form field rendering", () => {
  it("questionTextForm renders the markdown text field with its placeholder", () => {
    const html = getQuestionTextForm().render();
    expectIncludesAll(html, [
      "Question text",
      "<textarea",
      'placeholder="e.g. What is your T-shirt size?"',
      // markdown: true enables the in-editor preview hook
      "data-markdown-preview",
    ]);
  });

  it("questionTextForm requires both of its fields", () => {
    const html = getQuestionTextForm().render();
    // A question without text, or without a display type, must be refused by
    // the browser itself — dropping either `required` would let one through.
    expect(html).toMatch(/<textarea[^>]* required>/);
    expect(html).toMatch(/<select[^>]* required>/);
  });

  it("questionTextForm renders the display-type select with mapped labels", () => {
    const html = getQuestionTextForm().render();
    expectIncludesAll(html, [
      "Display as",
      "<select",
      // Each stored value maps to its own human label; a swapped ternary arm or
      // flipped === would mislabel one of these.
      '<option value="radio">Radio buttons</option>',
      '<option value="select">Select box</option>',
      '<option value="free_text">Free text</option>',
    ]);
  });

  it("questionTextForm renders the Ask select from the catalog", () => {
    const html = getQuestionTextForm().render();
    expectIncludesAll(html, [
      "Ask",
      'name="answerLevel"',
      '<option value="booking">One per order</option>',
      '<option value="listing">One per listing</option>',
      "Only a free-text question can ask once for each listing or item. You cannot change this after you add the question.",
    ]);
  });

  it("answerTextForm renders a text input with its placeholder", () => {
    const html = answerTextForm.render();
    expectIncludesAll(html, [
      "Answer text",
      'type="text"',
      'placeholder="e.g. Medium"',
    ]);
  });
});
