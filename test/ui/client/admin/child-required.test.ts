import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { initChildRequired } from "#src/ui/client/admin/child-required.ts";
import {
  childHintHtml,
  childPriceHtml,
  childQtyHtml,
  childSelectorHtml,
  namedControl,
  quantityHtml,
  soleChildHtml,
} from "#test-utils/booking-dom.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

const dom = createDomInstaller(["Event"]);

const installChoices = (
  parentQuantity: string,
  ...children: string[]
): void => {
  dom.installDom(
    quantityHtml("101", parentQuantity) +
      childSelectorHtml("101", children.join("")),
  );
};

const twoChoiceSetup = (): void =>
  installChoices(
    "2",
    childQtyHtml("101", "202", "2"),
    childQtyHtml("101", "303", "0"),
    childPriceHtml("101", "202"),
    childPriceHtml("101", "303"),
  );

const expectOnly202PriceRequired = (): void => {
  expect(namedControl("childPrice101_202").required).toBe(true);
  expect(namedControl("childPrice101_303").required).toBe(false);
};

const hint = (): Element => requireElement(document, '[data-child-hint="101"]');

describe("child required toggling", () => {
  afterEach(dom.cleanup);

  it("does nothing when there is no child selector on the page", () => {
    dom.installDom(
      [
        quantityHtml("101", "1"),
        childQtyHtml("101", "202", "1"),
        childPriceHtml("101", "202"),
      ].join(""),
    );

    initChildRequired();

    expect(namedControl("childPrice101_202").required).toBe(false);
  });

  it("requires only the price inputs of children with a positive quantity for an in-cart parent", () => {
    twoChoiceSetup();

    initChildRequired();

    expectOnly202PriceRequired();
  });

  it("relaxes all child price controls when the parent is at zero quantity", () => {
    installChoices(
      "0",
      childQtyHtml("101", "202", "2"),
      childPriceHtml("101", "202"),
    );

    initChildRequired();

    expect(namedControl("childPrice101_202").required).toBe(false);
  });

  it("re-requires the new price input when the buyer redistributes the quantities", () => {
    twoChoiceSetup();
    initChildRequired();
    expectOnly202PriceRequired();

    namedControl("childQty101_202").value = "1";
    const second = namedControl("childQty101_303");
    second.value = "1";
    second.dispatchEvent(new Event("change", { bubbles: true }));

    expect(namedControl("childPrice101_202").required).toBe(true);
    expect(namedControl("childPrice101_303").required).toBe(true);
  });

  it("requires no price input when an in-cart parent has no child chosen", () => {
    installChoices(
      "1",
      childQtyHtml("101", "202", "0"),
      childPriceHtml("101", "202"),
    );

    initChildRequired();

    expect(namedControl("childPrice101_202").required).toBe(false);
  });

  it("shows a live 'X of Q chosen' hint for an in-cart parent", () => {
    installChoices(
      "3",
      childQtyHtml("101", "202", "1"),
      childQtyHtml("101", "303", "1"),
      childHintHtml("101"),
    );
    initChildRequired();
    expect(hint().textContent).toBe("2 / 3");

    const child = namedControl("childQty101_303");
    child.value = "2";
    child.dispatchEvent(new Event("change", { bubbles: true }));
    expect(hint().textContent).toBe("3 / 3");
  });

  it("requires a sole auto-selected pay-more child's price when the parent is in the cart", () => {
    installChoices(
      "2",
      soleChildHtml("101", "202"),
      childPriceHtml("101", "202"),
    );

    initChildRequired();

    expect(namedControl("childPrice101_202").required).toBe(true);
  });

  it("does not require a sole pay-more child's price when the parent is at zero quantity", () => {
    installChoices(
      "0",
      soleChildHtml("101", "202"),
      childPriceHtml("101", "202"),
    );

    initChildRequired();

    expect(namedControl("childPrice101_202").required).toBe(false);
  });

  it("blanks the hint when the parent is at zero quantity", () => {
    installChoices("0", childQtyHtml("101", "202", "0"), childHintHtml("101"));

    initChildRequired();

    expect(hint().textContent).toBe("");
  });
});
