import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { ChildChoice } from "#booking/child-choices.ts";
import type { TicketListing } from "#booking/model.ts";
import { resolveParentChildChoices } from "#features/api/folded-booking.ts";
import type { ApiChildSelection } from "#features/api/request-schemas.ts";
import type { TicketCtx } from "#features/public/types.ts";
import { resolved } from "#test-utils/booking-model-fixtures.ts";

/** Direct, pure tests of the folded-booking API's child-selection layer —
 * `resolveParentChildChoices` (resolve submitted selections into structured
 * child choices, rejecting stranger slugs and conflicting per-child prices). */

const PARENT_ID = 1;

const childFixture = (id: number, slug: string): TicketListing =>
  resolved({ id, slug });

const ctxWithChildren = (
  children: TicketListing[],
): Pick<TicketCtx, "childrenByParentId"> => ({
  childrenByParentId: new Map([[PARENT_ID, children]]),
});

const resolveSelections = (selections: ApiChildSelection[]) =>
  resolveParentChildChoices(
    ctxWithChildren([childFixture(10, "child-a")]),
    PARENT_ID,
    selections,
  );

const expectResolved = (
  selections: ApiChildSelection[],
  expected: [number, ChildChoice][],
): ReadonlyMap<number, ChildChoice> => {
  const result = resolveSelections(selections);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  expect([...result.value]).toEqual(expected);
  return result.value;
};

const expectRefused = (
  selections: ApiChildSelection[],
  pattern: RegExp,
): void => {
  const result = resolveSelections(selections);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("Expected selection error");
  expect(result.error).toMatch(pattern);
};

describe("resolveParentChildChoices", () => {
  it("records a per-child quantity without priceRaw when customPrice is omitted", () => {
    const resolvedMap = expectResolved(
      [{ quantity: 2, slug: "child-a" }],
      [[10, { quantity: 2 }]],
    );
    expect("priceRaw" in (resolvedMap.get(10) ?? {})).toBe(false);
  });

  it("sums repeated slug entries into one child quantity", () => {
    expectResolved(
      [
        { quantity: 1, slug: "child-a" },
        { quantity: 2, slug: "child-a" },
      ],
      [[10, { quantity: 3 }]],
    );
  });

  it("records priceRaw when customPrice is given", () => {
    expectResolved(
      [{ customPrice: 30, quantity: 1, slug: "child-a" }],
      [[10, { priceRaw: "30", quantity: 1 }]],
    );
  });

  it("rejects a slug that is not a child of this parent", () => {
    expectRefused(
      [{ quantity: 1, slug: "stranger" }],
      /'stranger' is not a child/i,
    );
  });

  it("rejects duplicate entries for one child with conflicting prices", () => {
    expectRefused(
      [
        { customPrice: 30, quantity: 1, slug: "child-a" },
        { customPrice: 20, quantity: 1, slug: "child-a" },
      ],
      /Conflicting prices for 'child-a'/i,
    );
  });

  it("accepts repeated entries that agree on the price", () => {
    expectResolved(
      [
        { customPrice: 30, quantity: 1, slug: "child-a" },
        { customPrice: 30, quantity: 1, slug: "child-a" },
      ],
      [[10, { priceRaw: "30", quantity: 2 }]],
    );
  });
});
