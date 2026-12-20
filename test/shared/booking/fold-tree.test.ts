import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { type BuildTreeInput, buildBookingTree } from "#booking/build-tree.ts";
import {
  type ChildChoices,
  childChoicesFromForm,
} from "#booking/child-choices.ts";
import {
  childSelectableForSpan,
  type FoldBase,
  foldBookingTree,
  foldChild,
  resolveChildSelections,
  resolvedByNodeKey,
} from "#booking/fold-tree.ts";
import { formatAtomicError } from "#booking/form.ts";
import type { TicketListing } from "#booking/model.ts";
import type { ChildAllocation } from "#db/attendee-types.ts";
import type { Holiday } from "#db/holidays.ts";
import { t } from "#i18n";
import { FormParams } from "#shared/form-data.ts";
import { resolved } from "#test-utils/booking-model-fixtures.ts";
import { treePackage } from "#test-utils/package-cap-fixtures.ts";
import type { ListingWithCount } from "#types";

/** A cart line resolved against availability (the shape the fold reads). */
const tl = (id: number, over: Partial<ListingWithCount> = {}): TicketListing =>
  resolved({ id, ...over });

const formFrom = (record: Record<string, string>): ChildChoices =>
  childChoicesFromForm(new FormParams(new URLSearchParams(record)));

const baseOrder = (
  quantities: Map<number, number>,
  over: Partial<FoldBase> = {},
): FoldBase => ({
  customPrices: new Map(),
  date: null,
  dayCount: 1,
  hasCustomisable: false,
  quantities,
  ...over,
});

/** A fresh fold accumulator (the `FoldState` shape the walk threads). */
const freshState = () => ({
  allocations: [] as ChildAllocation[],
  customisableDuration: null as number | null,
  customPrices: new Map<number, number>(),
  listings: [] as TicketListing[],
  quantities: new Map<number, number>(),
});

const foldOf = (
  input: BuildTreeInput,
  choices: ChildChoices,
  base: FoldBase,
  holidays: Holiday[] = [],
) => {
  const tree = buildBookingTree(input);
  const resolved = resolvedByNodeKey(
    input.listings,
    input.childrenByParentId ?? new Map(),
    tree,
  );
  return foldBookingTree(tree, resolved, choices, base, holidays);
};

const foldOneChild = (
  childOver: Partial<ListingWithCount>,
  formRecord: Record<string, string>,
  parentQty: number,
  baseOver: Partial<FoldBase> = {},
) =>
  foldOf(
    {
      childrenByParentId: new Map([[1, [tl(9, childOver)]]]),
      listings: [tl(1)],
    },
    formFrom(formRecord),
    baseOrder(new Map([[1, parentQty]]), baseOver),
  );

const expectFoldError = (
  fold: ReturnType<typeof foldBookingTree>,
  error: string,
): void => {
  expect(fold.ok).toBe(false);
  if (fold.ok) return;
  expect(fold.error).toBe(error);
};

function expectFoldOk(
  fold: ReturnType<typeof foldBookingTree>,
): asserts fold is Extract<ReturnType<typeof foldBookingTree>, { ok: true }> {
  expect(fold.ok).toBe(true);
}

const PAY_MORE_CHILD: Partial<ListingWithCount> = {
  canPayMore: true,
  maxPrice: 5000,
  maxQuantity: 9,
  unitPrice: 1000,
};

const SOLD_OUT = t("public.ticket.child_sold_out", { name: "Test Listing" });

describe("foldBookingTree — walking the tree", () => {
  it("no parent with children returns the base order unchanged", () => {
    const fold = foldOf(
      { listings: [tl(1), tl(2)] },
      formFrom({}),
      baseOrder(new Map([[1, 2]])),
    );
    expect(fold.ok).toBe(true);
    if (!fold.ok) return;
    expect(fold.allocations).toEqual([]);
    expect([...fold.quantities]).toEqual([[1, 2]]);
    expect(fold.listings.map((l) => l.listing.id)).toEqual([1, 2]);
    expect(fold.hasCustomisable).toBe(false);
    expect(fold.dayCount).toBe(1);
  });

  it("a zero-quantity parent ignores its child fields entirely", () => {
    const fold = foldOneChild({ maxQuantity: 9 }, { childQty1_9: "5" }, 0);
    expect(fold.ok).toBe(true);
    if (!fold.ok) return;
    expect(fold.allocations).toEqual([]);
    expect(fold.quantities.has(9)).toBe(false);
  });

  it("a parent absent from the submitted quantities does not fold children", () => {
    const fold = foldOneChild({ maxQuantity: 9 }, { childQty1_9: "1" }, 1, {
      quantities: new Map(),
    });
    expectFoldOk(fold);
    expect(fold.allocations).toEqual([]);
    expect(fold.quantities.has(9)).toBe(false);
  });

  it("folds a posted child quantity into one allocation and an ordinary line", () => {
    const fold = foldOneChild({ maxQuantity: 9 }, { childQty1_9: "2" }, 2);
    expect(fold.ok).toBe(true);
    if (!fold.ok) return;
    expect(fold.allocations).toEqual([{ childId: 9, parentId: 1, qty: 2 }]);
    expect(fold.quantities.get(9)).toBe(2);
    assertArrayIncludes(
      fold.listings.map((l) => l.listing.id),
      [9],
    );
  });

  it("a parent booked through two paths folds its children exactly once", () => {
    const fold = foldOf(
      {
        childrenByParentId: new Map([[1, [tl(9, { maxQuantity: 9 })]]]),
        listings: [tl(1)],
        packages: [treePackage(3, [1])],
        standaloneListingIds: new Set([1]),
      },
      formFrom({ childQty1_9: "3" }),
      baseOrder(new Map([[1, 3]])),
    );
    expectFoldOk(fold);
    expect(fold.allocations).toEqual([{ childId: 9, parentId: 1, qty: 3 }]);
    expect(fold.listings.filter((info) => info.listing.id === 1)).toHaveLength(
      1,
    );
  });

  it("auto-fills a sole bookable child to the whole parent quantity", () => {
    const fold = foldOneChild({ maxQuantity: 9 }, {}, 3);
    expectFoldOk(fold);
    expect(fold.allocations).toEqual([{ childId: 9, parentId: 1, qty: 3 }]);
    expect(fold.quantities.get(9)).toBe(3);
  });

  it("the same child under two parents is two allocations but one summed line", () => {
    const child = tl(9, { maxQuantity: 9 });
    const input: BuildTreeInput = {
      childrenByParentId: new Map([
        [1, [child]],
        [2, [child]],
      ]),
      listings: [tl(1), tl(2)],
    };
    const fold = foldOf(
      input,
      formFrom({ childQty1_9: "1", childQty2_9: "1" }),
      baseOrder(
        new Map([
          [1, 1],
          [2, 1],
        ]),
      ),
    );
    expect(fold.ok).toBe(true);
    if (!fold.ok) return;
    expect(fold.allocations).toHaveLength(2);
    expect(fold.allocations.map((a) => a.parentId).sort()).toEqual([1, 2]);
    expect(fold.quantities.get(9)).toBe(2);
    expect(fold.listings.filter((l) => l.listing.id === 9)).toHaveLength(1);
  });

  it("a parent whose only child is sold out is rejected", () => {
    expectFoldError(
      foldOneChild({ attendeeCount: 1, maxAttendees: 1 }, {}, 1),
      SOLD_OUT,
    );
  });

  it("a daily child with no chosen date is not bookable (sold out)", () => {
    expectFoldError(
      foldOneChild({ listingType: "daily", maxQuantity: 9 }, {}, 1, {
        date: null,
      }),
      SOLD_OUT,
    );
  });

  it("rejects a positive quantity on a child not bookable under the parent", () => {
    expectFoldError(
      foldOneChild(
        { maxQuantity: 9 },
        { childQty1_8: "1", childQty1_9: "1" },
        1,
      ),
      t("public.ticket.child_required", { name: "Test Listing" }),
    );
  });

  it("ignores a child key that names no child id", () => {
    const fold = foldOneChild(
      { maxQuantity: 9 },
      { childQty1_9: "1", childQty1_abc: "1" },
      1,
    );
    expectFoldOk(fold);
    expect(fold.allocations).toEqual([{ childId: 9, parentId: 1, qty: 1 }]);
  });

  it("propagates a folded customisable child's shared duration", () => {
    const fold = foldOneChild(
      { customisableDays: true, dayPrices: { 1: 500 }, maxQuantity: 9 },
      { childQty1_9: "1" },
      1,
      { dayCount: 1, hasCustomisable: false },
    );
    expect(fold.ok).toBe(true);
    if (!fold.ok) return;
    expect(fold.hasCustomisable).toBe(true);
    expect(fold.dayCount).toBe(1);
  });

  it("keeps the page's own customisable flag when no child is customisable", () => {
    const fold = foldOneChild({ maxQuantity: 9 }, { childQty1_9: "1" }, 1, {
      dayCount: 2,
      hasCustomisable: true,
    });
    expect(fold.ok).toBe(true);
    if (!fold.ok) return;
    expect(fold.hasCustomisable).toBe(true);
    expect(fold.dayCount).toBe(2);
  });

  it("records a chosen pay-more child price", () => {
    const fold = foldOneChild(
      PAY_MORE_CHILD,
      { childPrice1_9: "20", childQty1_9: "1" },
      1,
    );
    expect(fold.ok).toBe(true);
    if (!fold.ok) return;
    expect(fold.customPrices.get(9)).toBe(2000);
  });

  it("handles a pay-more child submitted without a custom price field", () => {
    const missing = foldOneChild(PAY_MORE_CHILD, { childQty1_9: "1" }, 1);
    expect(missing).toEqual({
      error: "Test Listing: Please enter a price",
      ok: false,
    });
    const freePayMore = foldOneChild(
      { ...PAY_MORE_CHILD, unitPrice: 0 },
      { childQty1_9: "1" },
      1,
    );
    expectFoldOk(freePayMore);
    expect(freePayMore.customPrices.get(9)).toBe(0);
  });

  it("names the package in an invalid pay-more child price", () => {
    const fold = foldOneChild(
      PAY_MORE_CHILD,
      { childPrice1_9: "5", childQty1_9: "1" },
      1,
      { nameFor: () => "Mystery Box" },
    );
    expect(fold).toEqual({
      error: expect.stringMatching(/^Mystery Box: /),
      ok: false,
    });
  });

  it("rejects a child folded above its own max-purchasable", () => {
    const fold = foldOneChild({}, { childQty1_9: "2" }, 2, {
      nameFor: () => "Mystery Box",
    });
    expect(fold).toEqual({
      error: expect.stringContaining("Mystery Box"),
      ok: false,
      unavailable: true,
    });
  });

  it("an empty stand-in name still hides the child's real name", () => {
    // "" is a stand-in the page can hand over; it must not fall back to the
    // real listing name.
    const fold = foldOneChild({}, { childQty1_9: "2" }, 2, {
      nameFor: () => "",
    });
    expect(fold).toEqual({
      error: formatAtomicError("capacity_exceeded", ""),
      ok: false,
      unavailable: true,
    });
  });
});

describe("childSelectableForSpan", () => {
  it("with no span applies only the date/span-independent disqualifiers", () => {
    expect(childSelectableForSpan(tl(1), null)).toBe(true);
    expect(
      childSelectableForSpan(
        tl(1, { attendeeCount: 1, maxAttendees: 1 }),
        null,
      ),
    ).toBe(false);
  });

  it("with a span rejects a customisable child that can't price it", () => {
    const child = tl(1, {
      customisableDays: true,
      dayPrices: { 1: 500 },
      durationDays: 3,
    });
    expect(childSelectableForSpan(child, 1)).toBe(true);
    expect(childSelectableForSpan(child, 2)).toBe(false);
  });

  it("with a span rejects a fixed daily child whose duration differs", () => {
    const daily = tl(1, { durationDays: 2, listingType: "daily" });
    expect(childSelectableForSpan(daily, 2)).toBe(true);
    expect(childSelectableForSpan(daily, 1)).toBe(false);
  });
});

describe("resolveChildSelections — error counts", () => {
  const parent = tl(100, { name: "P" });

  it("reports the exact shortfall when too few are chosen", () => {
    const result = resolveChildSelections(
      parent,
      [tl(1, { maxQuantity: 9 }), tl(2, { maxQuantity: 9 })],
      3,
      formFrom({ childQty100_1: "1" }),
    );
    expect(result).toEqual({
      error: t("public.ticket.child_too_few", { count: 2, name: "P" }),
    });
  });

  it("reports the exact excess when too many are chosen", () => {
    const result = resolveChildSelections(
      parent,
      [tl(1, { maxQuantity: 9 })],
      1,
      formFrom({ childQty100_1: "3" }),
    );
    expect(result).toEqual({
      error: t("public.ticket.child_too_many", { count: 2, name: "P" }),
    });
  });

  it("treats malformed child quantities as no selection", () => {
    const result = resolveChildSelections(
      parent,
      [tl(1), tl(2)],
      2,
      formFrom({ childQty100_1: "2", childQty100_2: "2.9" }),
    );
    if (!Array.isArray(result)) throw new Error("Expected child selections");
    expect(result.map(({ child, qty }) => [child.listing.id, qty])).toEqual([
      [1, 2],
    ]);
  });
});

describe("foldChild — summing, capacity, duration, price", () => {
  it("a daily child skips the date-less max-purchasable cap", () => {
    const state = freshState();
    const daily = tl(9, { listingType: "daily", maxQuantity: 1 });
    expect(foldChild(state, daily, 5, 1, 1, undefined)).toBeNull();
    expect(state.quantities.get(9)).toBe(5);
  });

  it("records a matching duration once and rejects a second distinct one", () => {
    const state = freshState();
    const cust = tl(9, {
      customisableDays: true,
      dayPrices: { 1: 100, 2: 200 },
      durationDays: 2,
      maxQuantity: 9,
    });
    expect(foldChild(state, cust, 1, 2, 1, undefined)).toBeNull();
    expect(foldChild(state, cust, 1, 2, 2, undefined)).toBeNull();
    expect(state.customisableDuration).toBe(2);
    expect(foldChild(state, cust, 1, 1, 3, undefined)).toEqual({
      error: t("public.ticket.mixed_durations"),
    });
  });

  it("keeps a repeated price but rejects a conflicting one for the same child", () => {
    const state = freshState();
    const child = tl(9, {
      canPayMore: true,
      maxPrice: 9000,
      maxQuantity: 9,
    });
    expect(foldChild(state, child, 1, 1, 1, 2000)).toBeNull();
    expect(foldChild(state, child, 1, 1, 2, 2000)).toBeNull();
    expect(state.customPrices.get(9)).toBe(2000);
    expect(foldChild(state, child, 1, 1, 3, 2500, "Mystery Box")).toEqual({
      error: t("public.ticket.child_price_mismatch", { name: "Mystery Box" }),
    });
  });
});
