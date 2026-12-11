import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterAll, beforeAll, describe, it } from "@std/testing/bdd";
import {
  QuestionAnswersSection,
  QuestionEditPanel,
  QuestionListingsSection,
} from "#templates/admin/settings/question-detail.tsx";
import { resetFeaturePageTest } from "#test/ui/templates/admin/feature-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";
import { testListingWithCount } from "#test-utils/factories.ts";
import { testAnswer, testQuestion } from "#test-utils/factories-questions.ts";
import {
  setupQuestionPageTest,
  TEST_LISTINGS,
  tShirtQuestion,
} from "./questions/fixtures.ts";

describe("QuestionEditPanel", () => {
  beforeAll(setupQuestionPageTest);
  afterAll(resetFeaturePageTest);

  const question = tShirtQuestion;

  it("renders question text and edit form", () => {
    const html = String(QuestionEditPanel({ question }));
    expectIncludesAll(html, [
      "T-shirt size?",
      'action="/admin/questions/1/edit"',
      // The choice-type selector offers radio vs select, with the question's
      // current type (radio) pre-selected.
      '<select name="displayType"><option selected value="radio">Radio buttons</option><option value="select">Select box</option></select>',
    ]);
  });

  it("shows the submitted values and the error in place of the stored ones", () => {
    const html = String(
      QuestionEditPanel({
        error: "Question text is required",
        question,
        values: { displayType: "select", text: "Typed but not saved" },
      }),
    );
    expectIncludesAll(html, [
      "Question text is required",
      ">Typed but not saved</textarea>",
      '<option selected value="select">Select box</option>',
    ]);
    assert(!html.includes(">T-shirt size?</textarea>"));
  });

  it("locks the type on a free-text question's edit form", () => {
    const html = String(
      QuestionEditPanel({
        question: testQuestion({
          displayType: "free_text",
          id: 1,
          text: "Notes?",
        }),
      }),
    );
    // No selector — a hidden field keeps it free-text and the choice options
    // are not offered.
    assertStringIncludes(
      html,
      '<input name="displayType" type="hidden" value="free_text"',
    );
    assert(!html.includes("Radio buttons"));
    // The free-text note renders inside its prose block, so a free-text
    // question still explains why it has no answers.
    expectIncludesAll(html, [
      '<div class="prose">',
      "Free-text questions collect a typed answer",
    ]);
  });

  it("hides the edit form in read-only mode", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = String(QuestionEditPanel({ question }));
    assert(!html.includes('action="/admin/questions/1/edit"'));
  });
});

describe("QuestionAnswersSection", () => {
  beforeAll(setupQuestionPageTest);
  afterAll(resetFeaturePageTest);

  const question = tShirtQuestion;

  it("renders answer list linking to each answer's edit page", () => {
    const html = String(
      QuestionAnswersSection({ answerCounts: new Map(), question }),
    );
    expectIncludesAll(html, [
      "Small",
      "Large",
      'href="/admin/questions/1/answers/10/edit"',
      'href="/admin/questions/1/answers/11/edit"',
      '<form action="/admin/questions/1/answers" autocomplete="off" method="POST" id="add-answer" class="inline">',
    ]);
  });

  it("no longer links to answer deletion from the question page", () => {
    const html = String(
      QuestionAnswersSection({ answerCounts: new Map(), question }),
    );
    assert(!html.includes("/admin/questions/1/answers/10/delete"));
  });

  it("renders empty answers state", () => {
    const html = String(
      QuestionAnswersSection({
        answerCounts: new Map(),
        question: testQuestion({ id: 1, text: "Q?" }),
      }),
    );
    assertStringIncludes(html, "No answers yet");
  });

  it("renders nothing for a free-text question", () => {
    expect(
      QuestionAnswersSection({
        answerCounts: new Map(),
        question: testQuestion({
          displayType: "free_text",
          id: 1,
          text: "Notes?",
        }),
      }),
    ).toBeNull();
  });

  it("renders answers in a table with their selection totals", () => {
    const counts = new Map([
      [10, 5],
      [11, 3],
    ]);
    const html = String(
      QuestionAnswersSection({ answerCounts: counts, question }),
    );
    expectIncludesAll(html, [
      "<table",
      '<td class="col-quantity">5</td>',
      '<td class="col-quantity">3</td>',
    ]);
  });

  it("shows zero selections for answers with no stored total", () => {
    const html = String(
      QuestionAnswersSection({ answerCounts: new Map(), question }),
    );
    assertStringIncludes(html, '<td class="col-quantity">0</td>');
  });

  it("renders move-before and move-after buttons", () => {
    const html = String(
      QuestionAnswersSection({ answerCounts: new Map(), question }),
    );
    assertStringIncludes(html, "/answers/10/move-after");
    assert(!html.includes("/answers/10/move-before"));
    assertStringIncludes(html, "/answers/11/move-before");
    assert(!html.includes("/answers/11/move-after"));
    // The answers table carries the reorder Order column header when writable.
    assertStringIncludes(html, '<th class="col-reorder"></th>');
  });

  it("renders both move buttons for middle answer", () => {
    const q = testQuestion({
      answers: [
        testAnswer({ id: 10, sortOrder: 0, text: "A" }),
        testAnswer({ id: 11, sortOrder: 1, text: "B" }),
        testAnswer({ id: 12, sortOrder: 2, text: "C" }),
      ],
      id: 1,
      text: "Q?",
    });
    const html = String(
      QuestionAnswersSection({ answerCounts: new Map(), question: q }),
    );
    expectIncludesAll(html, [
      "/answers/11/move-before",
      "/answers/11/move-after",
    ]);
  });

  it("hides the write controls in read-only mode", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = String(
      QuestionAnswersSection({ answerCounts: new Map(), question }),
    );
    assert(!html.includes('action="/admin/questions/1/answers"'));
    assert(!html.includes("/admin/questions/1/answers/10/edit"));
    assert(!html.includes("/answers/10/move-"));
    assert(!html.includes('<th class="col-reorder">'));
  });
});

describe("QuestionListingsSection", () => {
  beforeAll(setupQuestionPageTest);
  afterAll(resetFeaturePageTest);

  const question = tShirtQuestion;

  it("renders empty state when no listings exist", () => {
    const html = String(
      QuestionListingsSection({
        allListings: [],
        assignedListingIds: new Set(),
        question,
      }),
    );
    expectIncludesAll(html, ["Assign to Listings", "No listings yet"]);
  });

  it("renders an listing checkbox for each listing", () => {
    const html = String(
      QuestionListingsSection({
        allListings: TEST_LISTINGS,
        assignedListingIds: new Set(),
        question,
      }),
    );
    expectIncludesAll(html, [
      '<form action="/admin/questions/1/listings" autocomplete="off" method="POST" id="question-listings">',
      "<legend>Linked listings:</legend>",
      'name="listingIds"',
      'value="1"',
      'value="2"',
      "Spring Gig",
      "Summer Gig",
    ]);
  });

  it("renders the assign-to-all toggle before the listing checkboxes", () => {
    const html = String(
      QuestionListingsSection({
        allListings: TEST_LISTINGS,
        assignedListingIds: new Set(),
        question: { ...question, assignAll: true },
      }),
    );
    const toggle = html.indexOf('checked name="assignAll" type="checkbox"');
    const firstListing = html.indexOf('name="listingIds"');
    expect(toggle).toBeGreaterThan(-1);
    expect(firstListing).toBeGreaterThan(toggle);
    assertStringIncludes(html, "Assign to all listings");
  });

  it("shows an '(all)' heading, not a stored-id count, when assign-all is set", () => {
    // assign_all applies to every listing even with no individually-ticked ids,
    // so the count must not read "(0)" next to a checked "Assign to all" toggle.
    const html = String(
      QuestionListingsSection({
        allListings: TEST_LISTINGS,
        assignedListingIds: new Set(),
        question: { ...question, assignAll: true },
      }),
    );
    assertStringIncludes(html, "<legend>Linked listings (all):</legend>");
    assert(!html.includes("Linked listings:"));
  });

  it("sorts a deactivated listing last and renders it muted", () => {
    const html = String(
      QuestionListingsSection({
        allListings: [
          testListingWithCount({ active: false, id: 1, name: "Retired Gig" }),
          testListingWithCount({ active: true, id: 2, name: "Live Gig" }),
        ],
        assignedListingIds: new Set(),
        question,
      }),
    );
    const live = html.indexOf('value="2"');
    const retired = html.indexOf(
      '<label class="muted"><input name="listingIds" type="checkbox" value="1"',
    );
    expect(live).toBeGreaterThan(-1);
    expect(retired).toBeGreaterThan(live);
  });

  it("checks listings the question is assigned to", () => {
    const html = String(
      QuestionListingsSection({
        allListings: TEST_LISTINGS,
        assignedListingIds: new Set([1]),
        question,
      }),
    );
    assertStringIncludes(
      html,
      'checked name="listingIds" type="checkbox" value="1"',
    );
    assert(
      !html.includes('checked name="listingIds" type="checkbox" value="2"'),
    );
  });

  it("joins multiple assigned listing names with a comma in read-only mode", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = String(
      QuestionListingsSection({
        allListings: TEST_LISTINGS,
        assignedListingIds: new Set([1, 2]),
        question: { ...question, assignAll: false },
      }),
    );
    assertStringIncludes(html, "<p>Spring Gig, Summer Gig</p>");
    assert(!html.includes('action="/admin/questions/1/listings"'));
  });
});
