import { expect } from "@std/expect";
import { afterEach, describe, it as test } from "@std/testing/bdd";
import {
  childSelectorParentIds,
  onSelectionChange,
  parentInCart,
  parentUnits,
  selectedListingIds,
} from "#src/ui/client/admin/child-selection.ts";
import {
  childQtySpec,
  childSelectorSpec,
  installFakeDom,
  packageSelectorSpec,
  quantitySpec,
  restoreDocument,
  soleChildSpec,
} from "#test-utils/fake-dom.ts";

describe("child selection helpers", () => {
  afterEach(restoreDocument);

  test("selectedListingIds includes page listings with quantity > 0", () => {
    installFakeDom([
      quantitySpec("101", "2"),
      quantitySpec("102", "0"),
      quantitySpec("103", ""), // blank -> NaN -> treated as 0
      // Only shares the prefix: it names no listing.
      { name: "quantityNote", tag: "input", value: "4" },
    ]);

    expect([...selectedListingIds()].sort()).toEqual(["101"]);
  });

  test("selectedListingIds adds each positive-quantity child of an in-cart parent", () => {
    installFakeDom([
      quantitySpec("101", "2"),
      childSelectorSpec("101"),
      childQtySpec("101", "202", "1"),
      childQtySpec("101", "303", "1"),
    ]);

    expect([...selectedListingIds()].sort()).toEqual(["101", "202", "303"]);
  });

  test("selectedListingIds ignores a zero-quantity child of an in-cart parent", () => {
    installFakeDom([
      quantitySpec("101", "1"),
      childSelectorSpec("101"),
      childQtySpec("101", "202", "1"),
      childQtySpec("101", "303", "0"),
    ]);

    expect([...selectedListingIds()].sort()).toEqual(["101", "202"]);
  });

  test("selectedListingIds ignores a child whose quantity control holds a malformed value", () => {
    // A tampered control value parses strictly: "2.9" / "1abc" are not
    // quantities (0), never a truncated number, so the child stays unselected —
    // matching the server's childQty parsing.
    installFakeDom([
      quantitySpec("101", "1"),
      childSelectorSpec("101"),
      childQtySpec("101", "202", "2"), // valid -> selected
      childQtySpec("101", "303", "2.9"), // malformed -> ignored
      childQtySpec("101", "404", "1abc"), // malformed -> ignored
    ]);

    expect([...selectedListingIds()].sort()).toEqual(["101", "202"]);
  });

  test("selectedListingIds ignores children whose parent is not in the cart", () => {
    installFakeDom([
      quantitySpec("101", "0"),
      childSelectorSpec("101"),
      childQtySpec("101", "202", "1"),
    ]);

    expect([...selectedListingIds()]).toEqual([]);
  });

  test("selectedListingIds ignores a disabled (sold-out) child control", () => {
    installFakeDom([
      quantitySpec("101", "1"),
      childSelectorSpec("101"),
      childQtySpec("101", "202", "1", true), // disabled -> never selectable
    ]);

    expect([...selectedListingIds()]).toEqual(["101"]);
  });

  test("selectedListingIds includes a sole auto-selected child when its parent is in the cart", () => {
    // A sole child renders an informational `data-sole-child` marker with NO
    // `childQty*` control, so the only signal it is active is the parent being
    // in the cart. Without this the active set omits it and its required
    // question would be hidden/de-required, failing the server fold.
    installFakeDom([
      quantitySpec("101", "2"),
      childSelectorSpec("101"),
      soleChildSpec("101", "202"),
    ]);

    expect([...selectedListingIds()].sort()).toEqual(["101", "202"]);
  });

  test("selectedListingIds omits a sole auto-selected child when its parent is at zero quantity", () => {
    installFakeDom([
      quantitySpec("101", "0"),
      childSelectorSpec("101"),
      soleChildSpec("101", "202"),
    ]);

    expect([...selectedListingIds()]).toEqual([]);
  });

  test("selectedListingIds includes every package member when a package is selected", () => {
    // A package page renders only the `packageQuantity<groupId>` selector, so
    // each member is active purely because a package is chosen (the submit path
    // derives their quantities from the package count).
    installFakeDom([packageSelectorSpec(["201:1", "202:1"], "2")]);

    expect([...selectedListingIds()].sort()).toEqual(["201", "202"]);
  });

  test("selectedListingIds excludes package members when no package is selected", () => {
    installFakeDom([packageSelectorSpec(["201", "202"], "0")]);

    expect([...selectedListingIds()]).toEqual([]);
  });

  test("selectedListingIds tolerates a package selector with no member ids", () => {
    installFakeDom([packageSelectorSpec([], "1")]);

    expect([...selectedListingIds()]).toEqual([]);
  });

  test("selectedListingIds tolerates a package selector missing its members attribute", () => {
    installFakeDom([{ name: "packageQuantity3", tag: "select", value: "1" }]);

    expect([...selectedListingIds()]).toEqual([]);
  });

  test("parentInCart is false when the parent has no quantity control", () => {
    installFakeDom([childSelectorSpec("101")]);

    expect(parentInCart("101")).toBe(false);
    expect(childSelectorParentIds()).toEqual(["101"]);
  });

  test("a package member parent is in the cart once a package is selected", () => {
    // A package page has no quantity_<parentId> control for its members, so the
    // parent's booked units come from its fixed per-package quantity × the
    // chosen package count — and its chosen children join the active set.
    installFakeDom([
      packageSelectorSpec(["101:2"], "3"),
      childSelectorSpec("101"),
      childQtySpec("101", "202", "6"),
    ]);

    expect(parentInCart("101")).toBe(true);
    expect(parentUnits("101")).toBe(6);
    expect([...selectedListingIds()].sort()).toEqual(["101", "202"]);
  });

  test("a package member parent's sole child activates with the package", () => {
    installFakeDom([
      packageSelectorSpec(["101:1"], "1"),
      childSelectorSpec("101"),
      soleChildSpec("101", "202"),
    ]);

    expect([...selectedListingIds()].sort()).toEqual(["101", "202"]);
  });

  test("parentUnits is 0 for a parent with neither a control nor a fieldset", () => {
    installFakeDom([packageSelectorSpec(["101"], "1")]);

    expect(parentUnits("999")).toBe(0);
  });

  test("parentUnits totals a parent's own control plus every package that books it", () => {
    // A dual-path parent: its own standalone row (2 units) plus two bundles —
    // one booking ×2 per package at count 1, another ×1 at count 3.
    installFakeDom([
      quantitySpec("101", "2"),
      packageSelectorSpec(["101:2", "555:1"], "1", "3"),
      packageSelectorSpec(["101"], "3", "4"),
    ]);

    expect(parentUnits("101")).toBe(2 + 2 * 1 + 1 * 3);
  });

  test("a package member parent leaves the cart when no package is selected", () => {
    installFakeDom([
      packageSelectorSpec(["101:2"], "0"),
      childSelectorSpec("101"),
      childQtySpec("101", "202", "2"),
    ]);

    expect(parentInCart("101")).toBe(false);
    expect(parentUnits("101")).toBe(0);
    expect([...selectedListingIds()]).toEqual([]);
  });

  test("onSelectionChange fires the listener for quantity and child-quantity changes", () => {
    const roots = installFakeDom([
      quantitySpec("101", "1"),
      childQtySpec("101", "202", "1"),
    ]);
    let calls = 0;

    onSelectionChange(() => {
      calls += 1;
    });
    roots[0]!.dispatch("change");
    roots[1]!.dispatch("change");

    expect(calls).toBe(2);
  });
});
