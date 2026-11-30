import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import { FormParams } from "#shared/form-data.ts";
import { setSavedFormData } from "#shared/forms/saved-data.ts";
import { renderQuestions } from "#templates/public/reservations/questions.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  testAnswer,
  testQuestion,
  testRadioQuestion,
} from "#test-utils/factories-questions.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

/** Two single-answer radio questions — the shared fixture for the
 *  "multiple questions" and "data-listing-ids" tests. */
const twoRadioQuestions = (): QuestionWithAnswers[] => [
  testRadioQuestion(1, "Q1", [[10, "A1"]]),
  testRadioQuestion(2, "Q2", [[20, "A2"]]),
];

/** The "Favourite colour?" question with Red/Blue radio answers — the
 *  canonical single-question fixture reused across radio, select, and
 *  saved-form-data tests. Override `displayType` for the select variant. */
const colourQuestion = (
  displayType: "radio" | "select" = "radio",
): QuestionWithAnswers[] => [
  testQuestion({
    answers: [
      testAnswer({ id: 10, sortOrder: 0, text: "Red" }),
      testAnswer({ id: 11, sortOrder: 1, text: "Blue" }),
    ],
    displayType: displayType,
    id: 1,
    text: "Favourite colour?",
  }),
];

describe("renderQuestions", () => {
  test("returns empty string for no questions", () => {
    expect(renderQuestions([]).toString()).toBe("");
  });

  test("never builds the page lines when no question asks once for each listing", () => {
    const html = renderQuestions(colourQuestion(), undefined, () => {
      throw new Error("The page lines were built");
    }).toString();

    assertStringIncludes(html, "Favourite colour?");
  });

  test("shows no field for a question that asks once for each listing when the page has no lines", () => {
    const perListing = testQuestion({
      answerLevel: "listing",
      displayType: "free_text",
      id: 1,
      text: "Pupil name",
    });

    expect(renderQuestions([perListing]).toString()).toBe("");
  });

  test("renders radio buttons for each answer", () => {
    const html = renderQuestions(colourQuestion()).toString();

    expectIncludesAll(html, [
      "Favourite colour?",
      'name="question1"',
      'value="10"',
      "Red",
      'value="11"',
      "Blue",
      "required",
      "<fieldset",
    ]);
  });

  test("omits a choice question whose answers are all deactivated", () => {
    const questions: QuestionWithAnswers[] = [
      testQuestion({
        answers: [
          { active: false, id: 10, questionId: 1, sortOrder: 0, text: "Red" },
        ],
        displayType: "radio" as const,
        id: 1,
        text: "Favourite colour?",
      }),
    ];

    expect(renderQuestions(questions).toString()).toBe("");
  });

  test("omits deactivated answers from the public form", () => {
    const questions: QuestionWithAnswers[] = [
      testQuestion({
        answers: [
          { active: true, id: 10, questionId: 1, sortOrder: 0, text: "Red" },
          {
            active: false,
            id: 11,
            questionId: 1,
            sortOrder: 1,
            text: "Blue",
          },
        ],
        displayType: "radio" as const,
        id: 1,
        text: "Favourite colour?",
      }),
    ];

    const html = renderQuestions(questions).toString();

    assertStringIncludes(html, "Red");
    assert(!html.includes("Blue</label>"));
    assert(!html.includes('value="11"'));
  });

  test("renders select boxes when configured", () => {
    const html = renderQuestions(colourQuestion("select")).toString();

    // The question text labels the <select> via a wrapping <label>, so the
    // control has an accessible name without a separate screen-reader element.
    expectIncludesAll(html, [
      '<label class="custom-question">Favourite colour?<select',
      '<select name="question1" required>',
      '<option value="">Select an answer</option>',
      '<option value="10">Red</option>',
    ]);
    assert(!html.includes('type="radio"'));
  });

  test("renders a free-text input when configured", () => {
    const questions: QuestionWithAnswers[] = [
      testQuestion({
        answers: [],
        displayType: "free_text" as const,
        id: 1,
        text: "Your name?",
      }),
    ];

    const html = renderQuestions(questions).toString();

    // The question text labels the text input via a wrapping <label>, matching
    // the select case, so the control has an accessible name on its own.
    expectIncludesAll(html, [
      '<label class="custom-question">Your name?<input',
      'name="question1"',
      'type="text"',
      "required",
    ]);
    assert(!html.includes("<select"));
    assert(!html.includes('type="radio"'));
  });

  test("restores a saved free-text answer from saved form data", async () => {
    const html = await withRequestContext(() => {
      setSavedFormData(new FormParams({ question1: "Ada Lovelace" }));
      return renderQuestions([
        testQuestion({
          answers: [],
          displayType: "free_text" as const,
          id: 1,
          text: "Your name?",
        }),
      ]).toString();
    });

    assertStringIncludes(html, 'value="Ada Lovelace"');
  });

  test("restores selected select answers from saved form data", async () => {
    const html = await withRequestContext(() => {
      setSavedFormData(new FormParams({ question1: "11" }));
      return renderQuestions(colourQuestion("select")).toString();
    });

    assertStringIncludes(html, '<option selected value="11">Blue</option>');
    assert(!html.includes('<option selected value="10">Red</option>'));
  });

  test("renders multiple questions", () => {
    const html = renderQuestions(twoRadioQuestions()).toString();

    expectIncludesAll(html, ['name="question1"', 'name="question2"']);
  });

  test("escapes HTML in question and answer text", () => {
    const questions: QuestionWithAnswers[] = [
      testQuestion({
        answers: [
          { active: true, id: 10, questionId: 1, sortOrder: 0, text: "S&M" },
        ],
        displayType: "radio" as const,
        id: 1,
        text: "What <b>size</b>?",
      }),
    ];

    const html = renderQuestions(questions).toString();

    expectIncludesAll(html, ["&lt;b&gt;", "S&amp;M"]);
    assert(!html.includes("<b>size</b>"));
  });

  test("adds data-listing-ids when questionListingMap is provided", () => {
    const listingMap = new Map([
      [1, [100, 200]],
      [2, [200]],
    ]);

    const html = renderQuestions(twoRadioQuestions(), listingMap).toString();

    expectIncludesAll(html, [
      'data-listing-ids="100 200"',
      'data-listing-ids="200"',
    ]);
  });

  test("omits data-listing-ids when no map provided", () => {
    const questions: QuestionWithAnswers[] = [
      testQuestion({
        answers: [
          { active: true, id: 10, questionId: 1, sortOrder: 0, text: "A1" },
        ],
        displayType: "radio" as const,
        id: 1,
        text: "Q1",
      }),
    ];

    const html = renderQuestions(questions).toString();

    assert(!html.includes("data-listing-ids"));
  });

  test("wraps simple question text in a label for free-text questions", () => {
    const html = renderQuestions([
      testQuestion({
        answers: [],
        displayType: "free_text" as const,
        id: 1,
        text: "Your name?",
      }),
    ]).toString();

    expectIncludesAll(html, ['<label class="custom-question">', "Your name?"]);
    assert(!html.includes('<div class="prose">'));
  });

  test("renders complex markdown as a prose div for free-text questions", () => {
    const html = renderQuestions([
      testQuestion({
        answers: [],
        displayType: "free_text" as const,
        id: 1,
        text: "Tell us **more** about yourself",
      }),
    ]).toString();

    expectIncludesAll(html, [
      '<div class="custom-question">',
      '<div class="prose" id="question-1-prose">',
      'aria-labelledby="question-1-prose"',
      "<strong>more</strong>",
    ]);
    assert(!html.includes("**more**"));
  });

  test("wraps simple question text in a label for select questions", () => {
    const html = renderQuestions(colourQuestion("select")).toString();

    assertStringIncludes(html, '<label class="custom-question">');
    assert(!html.includes('<div class="prose">'));
  });

  test("renders complex markdown as a prose div for select questions", () => {
    const html = renderQuestions([
      testQuestion({
        answers: [
          { active: true, id: 10, questionId: 1, sortOrder: 0, text: "Red" },
        ],
        displayType: "select" as const,
        id: 1,
        text: "Choose [a colour](https://example.com)",
      }),
    ]).toString();

    expectIncludesAll(html, [
      '<div class="custom-question">',
      '<div class="prose" id="question-1-prose">',
      'aria-labelledby="question-1-prose"',
      '<a href="https://example.com">a colour</a>',
    ]);
  });

  test("wraps simple question text in a legend for radio questions", () => {
    const html = renderQuestions(colourQuestion()).toString();

    assertStringIncludes(html, "<legend>Favourite colour?</legend>");
    assert(!html.includes('<div class="prose">'));
  });

  test("renders complex markdown as a prose div for radio questions", () => {
    const html = renderQuestions([
      testQuestion({
        answers: [
          { active: true, id: 10, questionId: 1, sortOrder: 0, text: "Red" },
        ],
        displayType: "radio" as const,
        id: 1,
        text: "# Heading\n\nPick a colour",
      }),
    ]).toString();

    expectIncludesAll(html, [
      '<fieldset aria-labelledby="question-1-prose" class="custom-question">',
      '<div class="prose" id="question-1-prose">',
      "<h1>Heading</h1>",
    ]);
    assert(!html.includes("<legend>"));
  });
});
