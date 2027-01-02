import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { TicketListing } from "#booking/model.ts";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import { groupListingAnswerSets } from "#db/questions/attendee-answers/save.ts";
import type { AddOnOption } from "#features/modifiers/resolve-db.ts";
import {
  type AnswerInfo,
  listingAnswerMaps,
  listingsWithQuantity,
  parseAddOnSelections,
  parseQuantities,
  parseQuantityValue,
  resolvePageDate,
  ticketFormErrorResponse,
  ticketResponse,
} from "#features/public/ticket-form.ts";
import { FormParams } from "#shared/forms/data.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { testListingWithCount } from "#test-utils/factories.ts";
import {
  oneListingTicketContext,
  ticketContext,
  twoListingContext,
} from "#test-utils/ticket-ctx.ts";

const question = (
  id: number,
  displayType: QuestionWithAnswers["displayType"],
): QuestionWithAnswers => ({
  answerLevel: "booking",
  answers:
    displayType === "free_text"
      ? []
      : [
          {
            active: true,
            id: id * 10,
            questionId: id,
            sortOrder: 0,
            text: "Answer",
          },
        ],
  assignAll: false,
  displayType,
  id,
  text: `Question ${id}`,
});

/** An AnswerInfo with everything empty except the given fields. */
const answerInfo = (over: Partial<AnswerInfo>): AnswerInfo => ({
  activeQuestions: [],
  answerIds: [],
  lineTextAnswers: [],
  selectedListingIds: new Set(),
  textAnswers: [],
  ...over,
});

/** Text map for a "Window seat" assign-all question (empty question→listing
 * map) applied across selected listings 101 and 202. */
const windowSeatAssignAllTextMap = () =>
  listingAnswerMaps(
    answerInfo({
      selectedListingIds: new Set([101, 202]),
      textAnswers: [{ questionId: 1, text: "Window seat" }],
    }),
    new Map(),
  ).textAnswers;

describe("ticket form answer grouping", () => {
  it("saves free-text-only submissions for the matching listing attendee", () => {
    const selectedListingIds = new Set([101]);
    const textMap = listingAnswerMaps(
      answerInfo({
        selectedListingIds,
        textAnswers: [{ questionId: 1, text: "Front row please" }],
      }),
      new Map([[1, [101]]]),
    ).textAnswers;

    const grouped = groupListingAnswerSets(
      [{ attendee: { id: 501 }, listing: { id: 101 } }],
      {},
      textMap,
    );

    expect(grouped.get(501)).toEqual({
      answerIds: [],
      textAnswers: [{ questionId: 1, text: "Front row please" }],
    });
  });

  it("scopes text and choice answers to the listings that ask each question", () => {
    const selectedListingIds = new Set([101, 202]);
    const questionListingMap = new Map([
      [1, [101]],
      [2, [202]],
    ]);
    const { answerIds: choiceMap, textAnswers: textMap } = listingAnswerMaps(
      answerInfo({
        activeQuestions: [question(1, "radio"), question(2, "free_text")],
        answerIds: [10],
        selectedListingIds,
        textAnswers: [{ questionId: 2, text: "Vegan" }],
      }),
      questionListingMap,
    );

    const grouped = groupListingAnswerSets(
      [
        { attendee: { id: 501 }, listing: { id: 101 } },
        { attendee: { id: 902 }, listing: { id: 202 } },
      ],
      choiceMap,
      textMap,
    );

    expect(grouped.get(501)).toEqual({ answerIds: [10] });
    expect(grouped.get(902)).toEqual({
      answerIds: [],
      textAnswers: [{ questionId: 2, text: "Vegan" }],
    });
  });

  it("accumulates multiple choice answers on one listing, in question order", () => {
    // Two active radio questions both assigned to listing 101. The parser yields
    // one submitted answer id per active choice question, in question order; both
    // must land in 101's bucket — the second must not overwrite the first (the
    // per-listing bucket is created once, then appended), and the answer index
    // must advance so each question reads its own submitted id.
    const choiceMap = listingAnswerMaps(
      answerInfo({
        activeQuestions: [question(1, "radio"), question(2, "radio")],
        answerIds: [11, 22],
        selectedListingIds: new Set([101]),
      }),
      new Map([
        [1, [101]],
        [2, [101]],
      ]),
    ).answerIds;
    expect(choiceMap).toEqual({ "101": [11, 22] });
  });

  it("skips an inactive-only choice question so answer ids stay aligned", () => {
    const inactiveOnly: QuestionWithAnswers = {
      answerLevel: "booking",
      answers: [
        { active: false, id: 10, questionId: 1, sortOrder: 0, text: "Gone" },
      ],
      assignAll: false,
      displayType: "radio",
      id: 1,
      text: "Q1",
    };
    // The parser skips the inactive-only question, so answerIds holds only the
    // active question's answer (20). The map must put it on Q2's listing (202),
    // not consume the slot for the skipped Q1 (101).
    const choiceMap = listingAnswerMaps(
      answerInfo({
        activeQuestions: [inactiveOnly, question(2, "radio")],
        answerIds: [20],
        selectedListingIds: new Set([101, 202]),
      }),
      new Map([
        [1, [101]],
        [2, [202]],
      ]),
    ).answerIds;

    expect(choiceMap).toEqual({ "202": [20] });
  });

  it("applies an assign-all question (absent from the map) to every selected listing", () => {
    // An empty map means the question is assigned to no listing in particular,
    // so it applies to every selected listing.
    const textMap = windowSeatAssignAllTextMap();

    expect(textMap).toEqual({
      "101": [{ questionId: 1, text: "Window seat" }],
      "202": [{ questionId: 1, text: "Window seat" }],
    });
  });

  it("deduplicates assign-all text answers by question for one attendee", () => {
    const textMap = windowSeatAssignAllTextMap();

    const grouped = groupListingAnswerSets(
      [
        { attendee: { id: 501 }, listing: { id: 101 } },
        { attendee: { id: 501 }, listing: { id: 202 } },
      ],
      {},
      textMap,
    );

    expect(grouped.get(501)).toEqual({
      answerIds: [],
      textAnswers: [{ questionId: 1, text: "Window seat" }],
    });
  });

  it("skips an attendee whose listing collected no answers", () => {
    const grouped = groupListingAnswerSets(
      [
        { attendee: { id: 501 }, listing: { id: 101 } },
        { attendee: { id: 902 }, listing: { id: 202 } },
      ],
      { "101": [10] },
      {},
    );

    expect(grouped.get(501)).toEqual({ answerIds: [10] });
    // Listing 202 asked nothing, so its attendee is left out entirely.
    expect(grouped.has(902)).toBe(false);
  });
});

describe("parseAddOnSelections", () => {
  const addOn = (id: number, maxQuantity: number): AddOnOption => ({
    id,
    maxQuantity,
    name: `Add-on ${id}`,
    priceLabel: "+£5",
    requiresPayment: false,
  });
  const form = (record: Record<string, string>): FormParams =>
    new FormParams(new URLSearchParams(record));

  it("reads each selected add-on's quantity as posted", () => {
    // A count above an add-on's ceiling is refused by validateFormState, so
    // the parser keeps the posted value instead of clamping it.
    const result = parseAddOnSelections(form({ addon5: "1", addon6: "2" }), [
      addOn(5, 10),
      addOn(6, 3),
    ]);
    expect(result).toEqual(
      new Map([
        [5, 1],
        [6, 2],
      ]),
    );
  });

  it("drops zero, missing, and not-offered add-ons", () => {
    // 5 is selected zero, 6 is offered but absent from the form, and addon7 has
    // a value but isn't an offered add-on — none of them produce a selection.
    const result = parseAddOnSelections(form({ addon5: "0", addon7: "4" }), [
      addOn(5, 10),
      addOn(6, 10),
    ]);
    expect(result).toEqual(new Map());
  });
});

describe("parseQuantities", () => {
  // Cast a minimal cart line — parseQuantities only reads these four fields, and
  // we deliberately set maxPurchasable > 0 on the unbookable lines (which
  // buildTicketListing would force to 0) to prove the skip stands on its own.
  const tl = (
    id: number,
    over: { isSoldOut?: boolean; isClosed?: boolean; maxPurchasable?: number },
  ): TicketListing => ({
    isClosed: false,
    isSoldOut: false,
    listing: testListingWithCount({ id }),
    maxPurchasable: 10,
    ...over,
  });

  it("skips sold-out and closed listings even when they report capacity", () => {
    // The guard skips a listing that is sold out OR closed — it must never be
    // relaxed to require both, or an unbookable listing with stale capacity would
    // book.
    const form = new FormParams(
      new URLSearchParams({
        quantity1: "3",
        quantity2: "4",
        quantity3: "2",
      }),
    );
    const result = parseQuantities(form, [
      tl(1, { isClosed: true, maxPurchasable: 5 }),
      tl(2, { isSoldOut: true, maxPurchasable: 5 }),
      tl(3, { maxPurchasable: 5 }),
    ]);
    expect(result).toEqual(new Map([[3, 2]]));
  });

  it("leaves out a listing whose box is absent or carries no number", () => {
    // An absent or cleared box must read as zero tickets, never one.
    const form = new FormParams(new URLSearchParams({ quantity2: "abc" }));
    expect(parseQuantities(form, [tl(1, {}), tl(2, {})])).toEqual(new Map());
  });

  it("keeps a listing the buyer chose exactly one ticket for", () => {
    const form = new FormParams(new URLSearchParams({ quantity1: "1" }));
    expect(parseQuantities(form, [tl(1, {})])).toEqual(new Map([[1, 1]]));
  });
});

describe("parseQuantityValue", () => {
  it("lifts a too-small count to the minimum default and parses plain counts", () => {
    expect(parseQuantityValue("0")).toBe(1);
    expect(parseQuantityValue("")).toBe(1);
    expect(parseQuantityValue("3")).toBe(3);
    expect(parseQuantityValue("9", 0)).toBe(9);
  });
});

describe("listingsWithQuantity", () => {
  const tl = (id: number): TicketListing => ({
    isClosed: false,
    isSoldOut: false,
    listing: testListingWithCount({ id }),
    maxPurchasable: 10,
  });

  it("keeps only the listings the buyer chose tickets for", () => {
    const chosen = tl(1);
    const declined = tl(2);
    expect(
      listingsWithQuantity(
        [chosen, declined],
        new Map([
          [1, 1],
          [2, 0],
        ]),
      ),
    ).toEqual([{ listing: chosen.listing, qty: 1 }]);
  });

  it("reads a listing the quantities map omits as zero", () => {
    expect(listingsWithQuantity([tl(1)], new Map())).toEqual([]);
  });
});

describe("resolvePageDate", () => {
  const daily = {
    listing: testListingWithCount({ listingType: "daily" }),
    qty: 1,
  };

  it("accepts a dateless selection but not a daily ticket in the same order", () => {
    const fixed = { listing: testListingWithCount(), qty: 1 };
    expect(resolvePageDate([], null, [fixed])).toEqual({
      date: null,
      ok: true,
    });
    expect(resolvePageDate([], null, [fixed, daily])).toEqual({
      error: "No dates are currently available for booking.",
      ok: false,
      status: 409,
    });
  });

  it("keeps a submitted date the page offers", () => {
    expect(
      resolvePageDate(["2026-05-01", "2026-05-02"], "2026-05-02", [daily]),
    ).toEqual({ date: "2026-05-02", ok: true });
  });

  it("refuses a page with dates when nothing was submitted", () => {
    // One offered date: a length check off by one would treat this as chosen.
    expect(resolvePageDate(["2026-05-01"], null, [daily])).toEqual({
      error: "Please select a valid date",
      ok: false,
      status: 400,
    });
  });

  it("refuses a submitted date the page does not offer", () => {
    expect(resolvePageDate(["2026-05-01"], "2026-05-09", [daily])).toEqual({
      error: "Please select a valid date",
      ok: false,
      status: 400,
    });
  });
});

describeWithEnv("ticket responses", { db: true }, () => {
  it("answers with the rendered page at 200 by default", async () => {
    const { ctx, listing } = await oneListingTicketContext();

    const response = ticketResponse(ctx)();
    expect(response.status).toBe(200);
    assertStringIncludes(await response.text(), listing.name);
  });

  it("carries the error and status it is given", async () => {
    const { ctx } = await oneListingTicketContext();

    const response = ticketResponse(ctx)("No room", 400);
    expect(response.status).toBe(400);
    assertStringIncludes(await response.text(), "No room");
  });

  it("redirects a form error back to the page the form lives on", async () => {
    const { ctx, first, second } = await twoListingContext();

    const response = ticketFormErrorResponse(ctx)("Pick one");
    // Two listings share one page address, joined by a plus.
    assertStringIncludes(
      response.headers.get("Location") ?? "",
      `/ticket/${first.slug}+${second.slug}`,
    );
  });

  it("counts months on a renewal page and tickets on a plain page", async () => {
    const tier = (monthsPerUnit: number) =>
      createTestListing({
        hidden: true,
        maxAttendees: 100,
        monthsPerUnit,
        purchaseOnly: true,
        unitPrice: 500 * monthsPerUnit,
      });
    const ctx = await ticketContext([(await tier(1)).id, (await tier(12)).id]);
    const monthsOption = '<option value="1">12 months</option>';

    const renewal = ticketResponse({ ...ctx, siteToken: "site-token" })();
    assertStringIncludes(await renewal.text(), monthsOption);
    expect(await ticketResponse(ctx)().text()).not.toContain(monthsOption);
  });
});
