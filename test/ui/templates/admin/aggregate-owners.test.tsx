import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterAll, beforeAll, describe, it as test } from "@std/testing/bdd";
import {
  AggregateMismatchRow,
  aggregateRecalculatePage,
  ownerMismatch,
  RunningTotalsSection,
} from "#templates/admin/aggregate-owners.tsx";
import {
  resetFeaturePageTest,
  setupFeaturePageTest,
} from "#test/ui/templates/admin/feature-page-test.ts";
import { registerListingTemplateHooks } from "#test/ui/templates/admin/listings/helpers.ts";
import { OWNER_SESSION } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";
import { testListingWithCount, testModifier } from "#test-utils/factories.ts";
import { testAnswer, testQuestion } from "#test-utils/factories-questions.ts";
import { setupQuestionPageTest } from "./questions/fixtures.ts";

const setupModifierPageTest = setupFeaturePageTest("modifiers");

/** booked_quantity mismatches (9 vs 4), tickets_count matches (5 vs 5). */
const oneMismatch = {
  bookedQuantity: { current: 9, recalculated: 4 },
  ticketsCount: { current: 5, recalculated: 5 },
};

const answerRecord = {
  answer: testAnswer({ id: 11, sortOrder: 1, text: "Large" }),
  question: testQuestion({ id: 1, text: "T-shirt size?" }),
};
const answerSnapshot = { timesSelected: { current: 7, recalculated: 5 } };

describe("aggregateRecalculatePage", () => {
  describe("listing", () => {
    registerListingTemplateHooks();

    test("shows current and attendee-derived totals with checkboxes", () => {
      const listing = testListingWithCount({ name: "Workshop" });
      const html = aggregateRecalculatePage("listing")(
        listing,
        {
          bookedQuantity: { current: 9, recalculated: 4 },
          ticketsCount: { current: 5, recalculated: 2 },
        },
        OWNER_SESSION,
      );
      expectIncludesAll(html, [
        "Recalculate: Workshop",
        `action="/admin/listings/recalculate/${listing.id}"`,
        "Current",
        "From customer data",
        "Compare the stored listing totals",
        "Save recalculated totals",
        'class="table-scroll"',
        'name="recalculateFields"',
        'value="bookedQuantity"',
        ">9<",
        ">4<",
        // The recalculate page marks the Home nav entry (/admin/) active.
        '<a class="active" href="/admin/">',
      ]);
    });
  });

  describe("modifier", () => {
    beforeAll(setupModifierPageTest);
    afterAll(resetFeaturePageTest);

    test("shows current and attendee-derived totals for the count aggregates", () => {
      const html = aggregateRecalculatePage("modifier")(
        testModifier({ id: 3, name: "Loyalty" }),
        {
          totalUses: { current: 9, recalculated: 4 },
          usageCount: { current: 5, recalculated: 2 },
        },
        OWNER_SESSION,
      );
      expectIncludesAll(html, [
        "Recalculate: Loyalty",
        'action="/admin/modifiers/recalculate/3"',
        "Compare the stored modifier totals",
        'name="recalculateFields"',
        'value="totalUses"',
        ">9<",
        ">4<",
        ">5<",
        ">2<",
        // The page marks the Modifiers section active in the admin nav.
        '<a class="active" href="/admin/modifiers">',
      ]);
      // total_revenue projects from the ledger, so it is not recalculable here.
      assert(!html.includes('value="total_revenue"'));
    });

    test("passes an error message through to the recalculate page", () => {
      const html = aggregateRecalculatePage("modifier")(
        testModifier({ name: "Loyalty" }),
        {
          totalUses: { current: 1, recalculated: 1 },
          usageCount: { current: 1, recalculated: 1 },
        },
        OWNER_SESSION,
        "Something went wrong",
      );
      assertStringIncludes(html, "Something went wrong");
    });
  });

  describe("answer", () => {
    beforeAll(setupQuestionPageTest);
    afterAll(resetFeaturePageTest);

    test("renders the recalculate form for the answer", () => {
      const html = aggregateRecalculatePage("answer")(
        answerRecord,
        answerSnapshot,
        OWNER_SESSION,
      );
      expectIncludesAll(html, [
        "Recalculate: Large",
        'action="/admin/questions/1/answers/11/recalculate"',
        'class="active" href="/admin/questions"',
        "Compare the stored selection total",
        '<div class="table-scroll">',
        // Current (stored) and recalculated (from customer answers) columns.
        "<td>7</td>",
        "<td>5</td>",
        'name="recalculateFields"',
      ]);
    });

    test("renders a success flash", () => {
      assertStringIncludes(
        aggregateRecalculatePage("answer")(
          answerRecord,
          answerSnapshot,
          OWNER_SESSION,
          undefined,
          "Selection total recalculated",
        ),
        "Selection total recalculated",
      );
    });
  });
});

describe("RunningTotalsSection", () => {
  describe("modifier", () => {
    beforeAll(setupModifierPageTest);
    afterAll(resetFeaturePageTest);

    test("renders the two count aggregates and a recalculate link", () => {
      const html = String(
        RunningTotalsSection({
          owner: "modifier",
          record: testModifier({ id: 1 }),
          values: { totalUses: 7, usageCount: 3 },
        }),
      );
      expectIncludesAll(html, [
        "<legend>Running totals</legend>",
        "Accuracy is not guaranteed.",
        'name="totalUses"',
        'value="7"',
        'name="usageCount"',
        'value="3"',
        '<a href="/admin/modifiers/recalculate/1">Recalculate from customer data</a>',
      ]);
      // The money total is projected from the ledger, not a running-totals field.
      assert(!html.includes('name="totalRevenue"'));
      assert(!html.includes("expected-actual-notice"));
    });
  });

  describe("listing", () => {
    registerListingTemplateHooks();

    test("leads with the drift notice and its recalculate link", () => {
      const listing = testListingWithCount({ id: 4 });
      const html = String(
        RunningTotalsSection({
          owner: "listing",
          record: listing,
          snapshot: oneMismatch,
          values: { bookedQuantity: 9, ticketsCount: 5 },
        }),
      );
      expectIncludesAll(html, [
        '<fieldset class="listing-section">',
        "Listing running totals do not match customer records.",
        "Expected values come from customer records.",
        '<a href="/admin/listings/recalculate/4">Review and recalculate totals</a>',
        // booked_quantity drifted (expected 4, got 9); tickets_count matched.
        "<strong>Total quantity ever</strong>: expected <strong>4</strong>, got <strong>9</strong>",
      ]);
      assert(!html.includes("<strong>Total sales records</strong>"));
    });
  });

  describe("answer", () => {
    beforeAll(setupQuestionPageTest);
    afterAll(resetFeaturePageTest);

    test("links nowhere once the site is read-only", () => {
      using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
      const html = String(
        RunningTotalsSection({
          owner: "answer",
          record: answerRecord,
          snapshot: answerSnapshot,
          values: { timesSelected: 7 },
        }),
      );
      expectIncludesAll(html, [
        "<legend>Selection total</legend>",
        "Answer selection total does not match customer answers.",
        "Recalculate from customer data",
      ]);
      assert(!html.includes("Review and recalculate total"));
      assert(!html.includes("/recalculate"));
    });
  });
});

describe("AggregateMismatchRow", () => {
  registerListingTemplateHooks();

  const listing = testListingWithCount({ name: "Workshop" });

  test("wraps the owner's drift notice in a labelled table row", () => {
    const html = AggregateMismatchRow(
      ownerMismatch("listing", listing, oneMismatch),
    )!.toString();

    expectIncludesAll(html, [
      "<th>Running total check</th>",
      "Listing running totals do not match customer records.",
      `/admin/listings/recalculate/${listing.id}`,
      "Review and recalculate totals",
      "<strong>Total quantity ever</strong>: expected <strong>4</strong>, got <strong>9</strong>",
    ]);
  });

  test("is null when every stored total already matches", () => {
    expect(
      AggregateMismatchRow(
        ownerMismatch("listing", listing, {
          bookedQuantity: { current: 3, recalculated: 3 },
          ticketsCount: { current: 2, recalculated: 2 },
        }),
      ),
    ).toBeNull();
  });
});
