import { expect } from "@std/expect";
import { afterEach, describe, it as test } from "@std/testing/bdd";
import { initChildRequired } from "#src/ui/client/admin/child-required.ts";
import {
  byName,
  childHintSpec,
  childPriceSpec,
  childQtySpec,
  childSelectorSpec,
  type FakeElement,
  installFakeDom,
  quantitySpec,
  restoreDocument,
  soleChildSpec,
} from "#test-utils/fake-dom.ts";

const byHint = (roots: FakeElement[], parentId: string): FakeElement =>
  roots.find((root) => root.dataset.childHint === parentId)!;

const twoChoiceSetup = () =>
  installFakeDom([
    quantitySpec("101", "2"),
    childSelectorSpec("101"),
    childQtySpec("101", "202", "2"),
    childQtySpec("101", "303", "0"),
    childPriceSpec("101", "202"),
    childPriceSpec("101", "303"),
  ]);

/** After init, only the chosen child (202) has a required price input; its
 *  sibling (303) does not — the initial state the redistribution tests check. */
const expectOnly202PriceRequired = (roots: FakeElement[]): void => {
  expect(byName(roots, "childPrice101_202").required).toBe(true);
  expect(byName(roots, "childPrice101_303").required).toBe(false);
};

describe("child required toggling", () => {
  afterEach(restoreDocument);

  test("does nothing when there is no child selector on the page", () => {
    installFakeDom([quantitySpec("101", "1")]);
    // No throw, no listener wiring needed.
    expect(() => initChildRequired()).not.toThrow();
  });

  test("requires only the price inputs of children with a positive quantity for an in-cart parent", () => {
    const roots = twoChoiceSetup();

    initChildRequired();

    // The chosen child's (202) price is required; the unselected sibling's is not.
    expectOnly202PriceRequired(roots);
  });

  test("relaxes all child price controls when the parent is at zero quantity", () => {
    const roots = installFakeDom([
      quantitySpec("101", "0"),
      childSelectorSpec("101"),
      childQtySpec("101", "202", "2"),
      childPriceSpec("101", "202"),
    ]);

    initChildRequired();

    expect(byName(roots, "childPrice101_202").required).toBe(false);
  });

  test("re-requires the new price input when the buyer redistributes the quantities", () => {
    const roots = twoChoiceSetup();

    initChildRequired();
    expectOnly202PriceRequired(roots);

    // Move one unit from 202 to 303 (still totalling 2).
    const first = byName(roots, "childQty101_202");
    const second = byName(roots, "childQty101_303");
    first.value = "1";
    second.value = "1";
    second.dispatch("change");

    expect(byName(roots, "childPrice101_202").required).toBe(true);
    expect(byName(roots, "childPrice101_303").required).toBe(true);
  });

  test("requires no price input when an in-cart parent has no child chosen", () => {
    const roots = installFakeDom([
      quantitySpec("101", "1"),
      childSelectorSpec("101"),
      childQtySpec("101", "202", "0"),
      childPriceSpec("101", "202"),
    ]);

    initChildRequired();

    expect(byName(roots, "childPrice101_202").required).toBe(false);
  });

  test("shows a live 'X of Q chosen' hint for an in-cart parent", () => {
    const roots = installFakeDom([
      quantitySpec("101", "3"),
      childSelectorSpec("101"),
      childQtySpec("101", "202", "1"),
      childQtySpec("101", "303", "1"),
      childHintSpec("101"),
    ]);

    initChildRequired();
    // 2 of the parent's 3 add-ons chosen so far.
    expect(byHint(roots, "101").textContent).toBe("2 / 3");

    // Choosing the third add-on completes the total.
    byName(roots, "childQty101_303").value = "2";
    byName(roots, "childQty101_303").dispatch("change");
    expect(byHint(roots, "101").textContent).toBe("3 / 3");
  });

  test("requires a sole auto-selected pay-more child's price when the parent is in the cart", () => {
    // A sole bookable child renders informational (no `childQty*` control), so
    // `chosenChildIds` never reports it. Its pay-more price input is still
    // collected and the server fold rejects a blank one, so it must be required
    // whenever the parent is in the cart.
    const roots = installFakeDom([
      quantitySpec("101", "2"),
      childSelectorSpec("101"),
      soleChildSpec("101", "202"),
      childPriceSpec("101", "202"),
    ]);

    initChildRequired();

    expect(byName(roots, "childPrice101_202").required).toBe(true);
  });

  test("does not require a sole pay-more child's price when the parent is at zero quantity", () => {
    const roots = installFakeDom([
      quantitySpec("101", "0"),
      childSelectorSpec("101"),
      soleChildSpec("101", "202"),
      childPriceSpec("101", "202"),
    ]);

    initChildRequired();

    expect(byName(roots, "childPrice101_202").required).toBe(false);
  });

  test("blanks the hint when the parent is at zero quantity", () => {
    const roots = installFakeDom([
      quantitySpec("101", "0"),
      childSelectorSpec("101"),
      childQtySpec("101", "202", "0"),
      childHintSpec("101"),
    ]);

    initChildRequired();
    expect(byHint(roots, "101").textContent).toBe("");
  });
});
