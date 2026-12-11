import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import {
  childSelectorParentIds,
  onSelectionChange,
  parentInCart,
  parentUnits,
  selectedListingIds,
} from "#src/ui/client/admin/child-selection.ts";
import {
  childQtyHtml,
  childSelectorHtml,
  namedControl,
  packageSelectorHtml,
  quantityHtml,
  soleChildHtml,
} from "#test-utils/booking-dom.ts";
import { createDomInstaller } from "#test-utils/happy-dom.ts";

describe("child selection helpers", () => {
  const dom = createDomInstaller(["Event"]);
  afterEach(dom.cleanup);

  const selectedCases: [string, string[], string[]][] = [
    [
      "includes page listings with quantity > 0",
      [
        quantityHtml("101", "2"),
        quantityHtml("102", "0"),
        quantityHtml("103", ""),
        '<input name="quantityNote" value="4">',
      ],
      ["101"],
    ],
    [
      "adds each positive-quantity child of an in-cart parent",
      [
        quantityHtml("101", "2"),
        childSelectorHtml(
          "101",
          childQtyHtml("101", "202", "1") + childQtyHtml("101", "303", "1"),
        ),
      ],
      ["101", "202", "303"],
    ],
    [
      "ignores a zero-quantity child of an in-cart parent",
      [
        quantityHtml("101", "1"),
        childSelectorHtml(
          "101",
          childQtyHtml("101", "202", "1") + childQtyHtml("101", "303", "0"),
        ),
      ],
      ["101", "202"],
    ],
    [
      "ignores a child whose quantity control holds a malformed value",
      [
        quantityHtml("101", "1"),
        childSelectorHtml(
          "101",
          [
            childQtyHtml("101", "202", "2"),
            childQtyHtml("101", "303", "2.9"),
            childQtyHtml("101", "404", "1abc"),
          ].join(""),
        ),
      ],
      ["101", "202"],
    ],
    [
      "ignores children whose parent is not in the cart",
      [
        quantityHtml("101", "0"),
        childSelectorHtml("101", childQtyHtml("101", "202", "1")),
      ],
      [],
    ],
    [
      "ignores a disabled (sold-out) child control",
      [
        quantityHtml("101", "1"),
        childSelectorHtml("101", childQtyHtml("101", "202", "1", true)),
      ],
      ["101"],
    ],
    [
      "includes a sole auto-selected child when its parent is in the cart",
      [
        quantityHtml("101", "2"),
        childSelectorHtml("101", soleChildHtml("101", "202")),
      ],
      ["101", "202"],
    ],
    [
      "omits a sole auto-selected child when its parent is at zero quantity",
      [
        quantityHtml("101", "0"),
        childSelectorHtml("101", soleChildHtml("101", "202")),
      ],
      [],
    ],
    [
      "includes every package member when a package is selected",
      [packageSelectorHtml(["201:1", "202:1"], "2")],
      ["201", "202"],
    ],
    [
      "excludes package members when no package is selected",
      [packageSelectorHtml(["201", "202"], "0")],
      [],
    ],
    [
      "tolerates a package selector with no member ids",
      [packageSelectorHtml([], "1")],
      [],
    ],
    [
      "tolerates a package selector missing its members attribute",
      [
        '<select name="packageQuantity3"><option value="1" selected>1</option></select>',
      ],
      [],
    ],
    [
      "includes a package member parent's sole child when a package is selected",
      [
        packageSelectorHtml(["101:1"], "1"),
        childSelectorHtml("101", soleChildHtml("101", "202")),
      ],
      ["101", "202"],
    ],
  ];

  for (const [description, controls, ids] of selectedCases) {
    it(`selectedListingIds ${description}`, () => {
      dom.installDom(controls.join(""));
      expect([...selectedListingIds()].sort()).toEqual(ids);
    });
  }

  it("parentInCart is false when the parent has no quantity control", () => {
    dom.installDom(childSelectorHtml("101"));

    expect(parentInCart("101")).toBe(false);
    expect(childSelectorParentIds()).toEqual(["101"]);
  });

  it("a package member parent is in the cart once a package is selected", () => {
    dom.installDom(
      packageSelectorHtml(["101:2"], "3") +
        childSelectorHtml("101", childQtyHtml("101", "202", "6")),
    );

    expect(parentInCart("101")).toBe(true);
    expect(parentUnits("101")).toBe(6);
    expect([...selectedListingIds()].sort()).toEqual(["101", "202"]);
  });

  it("parentUnits is 0 for a parent with neither a control nor a fieldset", () => {
    dom.installDom(packageSelectorHtml(["101"], "1"));

    expect(parentUnits("999")).toBe(0);
  });

  it("parentUnits totals a parent's own control plus every package that books it", () => {
    dom.installDom(
      [
        quantityHtml("101", "2"),
        packageSelectorHtml(["101:2", "555:1"], "1", "3"),
        packageSelectorHtml(["101"], "3", "4"),
      ].join(""),
    );

    expect(parentUnits("101")).toBe(2 + 2 * 1 + 1 * 3);
  });

  it("a package member parent leaves the cart when no package is selected", () => {
    dom.installDom(
      packageSelectorHtml(["101:2"], "0") +
        childSelectorHtml("101", childQtyHtml("101", "202", "2")),
    );

    expect(parentInCart("101")).toBe(false);
    expect(parentUnits("101")).toBe(0);
    expect([...selectedListingIds()]).toEqual([]);
  });

  it("onSelectionChange fires the listener for quantity and child-quantity changes", () => {
    dom.installDom(
      quantityHtml("101", "1") +
        childSelectorHtml("101", childQtyHtml("101", "202", "1")),
    );
    const selected: string[][] = [];
    onSelectionChange(() => selected.push([...selectedListingIds()].sort()));

    const child = namedControl("childQty101_202");
    child.value = "0";
    child.dispatchEvent(new Event("change", { bubbles: true }));
    const parent = namedControl("quantity101");
    parent.value = "0";
    parent.dispatchEvent(new Event("change", { bubbles: true }));

    expect(selected).toEqual([["101"], []]);
  });
});
