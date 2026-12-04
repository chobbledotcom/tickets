import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { buildBookingTree } from "#booking/build-tree.ts";
import type { TreePackage } from "#booking/page-packages.ts";
import { resolved } from "#test-utils/booking-model-fixtures.ts";
import { treePackage } from "#test-utils/package-cap-fixtures.ts";

describe("buildBookingTree — standalone listing nodes (no root)", () => {
  test("builds a top-level node addressed by its own listing id", () => {
    const tree = buildBookingTree({
      listings: [resolved({ id: 5 })],
    });
    const node = tree.nodes[0]!;
    expect(node.nodeKey).toBe("listing:5");
    expect(node.edgeRef).toEqual({ kind: "none" });
    expect(node.listingId).toBe(5);
    expect(node.visibility).toBe("SHOWN");
    expect(node.quantityRule).toEqual({ kind: "BUYER_CHOICE" });
  });

  test("multiple listings each become their own top-level node, in order", () => {
    const tree = buildBookingTree({
      listings: [resolved({ id: 1 }), resolved({ id: 2 })],
    });
    expect(tree.nodes.map((n) => n.nodeKey)).toEqual([
      "listing:1",
      "listing:2",
    ]);
  });
});

describe("buildBookingTree — group member nodes", () => {
  test("builds a node addressed by group and listing id", () => {
    const tree = buildBookingTree({
      listings: [resolved({ id: 5 })],
      rootGroupId: 3,
    });
    const node = tree.nodes[0]!;
    expect(node.nodeKey).toBe("group:3/member:5");
    expect(node.edgeRef).toEqual({ groupId: 3, kind: "group_member" });
    expect(node.quantityRule).toEqual({ kind: "BUYER_CHOICE" });
  });
});

describe("buildBookingTree — package member nodes", () => {
  const packageMemberTree = (overrides: Partial<TreePackage> = {}) =>
    buildBookingTree({
      listings: [resolved({ id: 5 })],
      packages: [treePackage(3, [5], overrides)],
    });

  test("builds a node addressed by the package group and listing id", () => {
    const node = packageMemberTree().nodes[0]!;
    expect(node.nodeKey).toBe("package:3/member:5");
    expect(node.edgeRef).toEqual({ groupId: 3, kind: "group_member" });
  });

  test("defaults the fixed quantity to 1 when none is given", () => {
    expect(packageMemberTree().nodes[0]!.quantityRule).toEqual({
      kind: "FIXED",
      qty: 1,
    });
  });

  test("uses the given fixed quantity for a member", () => {
    const tree = packageMemberTree({ quantities: new Map([[5, 3]]) });
    expect(tree.nodes[0]!.quantityRule).toEqual({ kind: "FIXED", qty: 3 });
  });

  test("is shown by default", () => {
    expect(packageMemberTree().nodes[0]!.visibility).toBe("SHOWN");
  });

  test("is hidden when the package hides its listings", () => {
    const tree = packageMemberTree({ hideListings: true });
    expect(tree.nodes[0]!.visibility).toBe("HIDDEN");
  });

  test("a listing outside the package's members builds standalone", () => {
    // The owning package is looked up per listing, so a bundle beside an
    // ordinary listing never swallows it.
    const tree = buildBookingTree({
      listings: [resolved({ id: 5 }), resolved({ id: 6 })],
      packages: [treePackage(3, [5])],
    });
    expect(tree.nodes[1]!.nodeKey).toBe("listing:6");
    expect(tree.nodes[1]!.quantityRule).toEqual({ kind: "BUYER_CHOICE" });
  });
});
