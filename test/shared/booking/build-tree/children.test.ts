import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { type BuildTreeInput, buildBookingTree } from "#booking/build-tree.ts";
import { resolved } from "#test-utils/booking-model-fixtures.ts";
import { treePackage } from "#test-utils/package-cap-fixtures.ts";
import type { ListingWithCount } from "#types";

/** A parent (id 1) with one required child (id 9), for tests that only need
 * to vary the child's own listing fields or the surrounding tree input. */
const treeWithChild = (
  childOverrides: Partial<ListingWithCount> = {},
  treeOverrides: Partial<BuildTreeInput> = {},
) =>
  buildBookingTree({
    childrenByParentId: new Map([
      [1, [resolved({ id: 9, ...childOverrides })]],
    ]),
    listings: [resolved({ id: 1 })],
    ...treeOverrides,
  });

describe("buildBookingTree — price rule", () => {
  it("a standard listing uses BASE by default", () => {
    const tree = buildBookingTree({
      listings: [
        resolved({ canPayMore: false, customisableDays: false, id: 1 }),
      ],
    });
    expect(tree.nodes[0]!.priceRule).toEqual({ kind: "BASE" });
  });

  it("a pay-what-you-want listing uses PAY_MORE", () => {
    const tree = buildBookingTree({
      listings: [
        resolved({
          canPayMore: true,
          id: 1,
          maxPrice: 5000,
          unitPrice: 1000,
        }),
      ],
    });
    expect(tree.nodes[0]!.priceRule).toEqual({ kind: "PAY_MORE" });
  });

  it("a customisable listing uses DAY_PRICE with no overrides outside a package", () => {
    const tree = buildBookingTree({
      listings: [resolved({ customisableDays: true, id: 1 })],
    });
    expect(tree.nodes[0]!.priceRule).toEqual({
      kind: "DAY_PRICE",
      overrides: undefined,
    });
  });

  it("a package member's flat price override wins over pay-what-you-want", () => {
    const tree = buildBookingTree({
      listings: [
        resolved({
          canPayMore: true,
          id: 1,
          maxPrice: 5000,
          unitPrice: 1000,
        }),
      ],
      packages: [treePackage(3, [1], { prices: new Map([[1, 2500]]) })],
    });
    expect(tree.nodes[0]!.priceRule).toEqual({
      amountMinor: 2500,
      kind: "OVERRIDE",
    });
  });

  it("a package member's per-day overrides ride the DAY_PRICE rule", () => {
    const dayOverrides = new Map([[3, 900]]);
    const tree = buildBookingTree({
      listings: [resolved({ customisableDays: true, id: 1 })],
      packages: [
        treePackage(3, [1], { dayPrices: new Map([[1, dayOverrides]]) }),
      ],
    });
    expect(tree.nodes[0]!.priceRule).toEqual({
      kind: "DAY_PRICE",
      overrides: dayOverrides,
    });
  });
});

describe("buildBookingTree — child nodes", () => {
  it("builds a child node addressed by the parent's full nodeKey", () => {
    const tree = treeWithChild();
    const childNode = tree.nodes[0]!.children[0]!;
    expect(childNode.nodeKey).toBe("listing:1/child:9");
    expect(childNode.edgeRef).toEqual({ kind: "parent_child", parentId: 1 });
    expect(childNode.quantityRule).toEqual({ kind: "BUYER_CHOICE" });
  });

  it("has no children when the parent has no children entry", () => {
    const tree = buildBookingTree({
      listings: [resolved({ id: 1 })],
    });
    expect(tree.nodes[0]!.children).toEqual([]);
  });

  it("builds every child for a parent with multiple children, in order", () => {
    const tree = buildBookingTree({
      childrenByParentId: new Map([
        [1, [resolved({ id: 9 }), resolved({ id: 10 })]],
      ]),
      listings: [resolved({ id: 1 })],
    });
    expect(tree.nodes[0]!.children.map((c) => c.listingId)).toEqual([9, 10]);
  });

  it("a package member's own children use the package-member ancestor path", () => {
    const tree = treeWithChild({}, { packages: [treePackage(3, [1])] });
    expect(tree.nodes[0]!.children[0]!.nodeKey).toBe(
      "package:3/member:1/child:9",
    );
  });

  describe("visibility", () => {
    it("a child is shown when neither it nor its parent is hidden", () => {
      const tree = treeWithChild();
      expect(tree.nodes[0]!.children[0]!.visibility).toBe("SHOWN");
    });

    it("a child is hidden when its own listing is hidden", () => {
      const tree = treeWithChild({ hidden: true });
      expect(tree.nodes[0]!.children[0]!.visibility).toBe("HIDDEN");
    });

    it("a child is hidden when its hidden package-member parent is hidden, even if the child itself isn't", () => {
      const tree = treeWithChild(
        {},
        { packages: [treePackage(3, [1], { hideListings: true })] },
      );
      expect(tree.nodes[0]!.children[0]!.visibility).toBe("HIDDEN");
    });
  });
});
