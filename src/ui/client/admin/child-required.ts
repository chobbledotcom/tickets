// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Re-require the selected children's price inputs and show a live "X of Q
 * chosen" hint in the browser (per-unit selection model).
 *
 * The no-JS baseline renders every child control non-required (the server enforces
 * the per-parent total and each chosen child's price). With JS we tighten it for
 * inline feedback. For an in-cart parent, only the price inputs of children given
 * a positive `childQty*` carry `required`. A per-parent hint shows how many
 * add-ons are chosen out of the parent's quantity. A zero-quantity parent relaxes
 * all of its child controls so it can never block a buyer booking another listing. */
import { forEachMatch, requiredAttribute } from "#src/ui/client/dom.ts";
import {
  activeChildIds,
  childQtyTotal,
  initParentSelectors,
  onSelectionChange,
  parentInCart,
  parentUnits,
} from "./child-selection.ts";

/** Update the per-parent "X of Q chosen" hint, when one is rendered. */
const updateHint = (parentId: string, chosen: number): void => {
  const hint = document.querySelector<HTMLElement>(
    `[data-child-hint="${parentId}"]`,
  );
  if (hint === null) return;
  hint.textContent = parentInCart(parentId)
    ? `${chosen} / ${parentUnits(parentId)}`
    : "";
};

/** Apply `required` to one parent's pay-more price inputs for the current
 * selection and refresh its hint. */
const updateParent = (parentId: string): void => {
  const inCart = parentInCart(parentId);
  const required = activeChildIds(parentId);
  forEachMatch<HTMLInputElement>(
    `[name^="childPrice${parentId}_"]`,
    (price) => {
      const childId = requiredAttribute(price, "name").slice(
        `childPrice${parentId}_`.length,
      );
      price.required = inCart && required.has(childId);
    },
  );
  updateHint(parentId, inCart ? childQtyTotal(parentId) : 0);
};

export const initChildRequired = (): void =>
  initParentSelectors(onSelectionChange, updateParent);
