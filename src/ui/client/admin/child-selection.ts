// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Shared helpers for the parent/child booking gate's client enhancement.
 *
 * A folded child is never a `quantity<id>` line. It uses a per-child
 * `childQty<parentId>_<childId>` control whose total matches the parent's
 * quantity. Active listings come from `quantity<id> > 0` and positive
 * `childQty*` controls under in-cart parents. These helpers compute that set
 * so visibility and required scripts share one definition. */

/** The numeric value of a quantity-style control (`quantity<id>`,
 * `childQty*`), or 0 when absent/blank/invalid. A disabled control counts as 0
 * (a sold-out child can never be selected). */
export const controlQty = (
  control: HTMLSelectElement | HTMLInputElement | null,
): number => {
  if (control === null || control.disabled) return 0;
  // Only a non-negative integer string counts as a quantity, matching server
  // child_qty parsing. Tampered values like "2.9" or "1abc" read as 0 instead
  // of truncating. This prevents client/server drift.
  const raw = control.value.trim();
  return /^(0|[1-9]\d*)$/.test(raw) ? Number.parseInt(raw, 10) : 0;
};

/** The numeric value of the control a form field name names, or 0 when it is
 * absent or blank. */
export const namedControlQty = (name: string): number =>
  controlQty(
    document.querySelector<HTMLSelectElement | HTMLInputElement>(
      `[name="${name}"]`,
    ),
  );

/** The numeric quantity of a `quantity<id>` control, or 0 when absent/blank. */
export const quantityValue = (id: string): number =>
  namedControlQty(`quantity${id}`);

/** The listing id of a `quantity<id>` control, or null for a control that
 *  only shares the prefix. */
const listingIdOfQuantity = (
  control: HTMLSelectElement | HTMLInputElement,
): string | null =>
  /^quantity(\d+)$/.exec(control.getAttribute("name")!)?.[1] ?? null;

/** Every `childQty<parentId>_<childId>` control of a parent. */
export const childQtyControls = (
  parentId: string,
): (HTMLSelectElement | HTMLInputElement)[] => [
  ...document.querySelectorAll<HTMLSelectElement | HTMLInputElement>(
    `[name^="childQty${parentId}_"]`,
  ),
];

/** The child id encoded in a `childQty<parentId>_<childId>` control's name. */
export const childIdOf = (
  parentId: string,
  control: HTMLSelectElement | HTMLInputElement,
): string => control.getAttribute("name")!.slice(`childQty${parentId}_`.length);

/** The total per-unit quantity chosen across a parent's child controls. */
export const childQtyTotal = (parentId: string): number =>
  childQtyControls(parentId).reduce((total, c) => total + controlQty(c), 0);

/** The child ids with a positive chosen quantity under a parent. */
export const chosenChildIds = (parentId: string): Set<string> =>
  new Set(
    childQtyControls(parentId)
      .filter((control) => controlQty(control) > 0)
      .map((control) => childIdOf(parentId, control)),
  );

/** Return a parent's SOLE auto-selected child id, or null when none exists. A
 * parent with one bookable child emits `data-sole-child` with no `childQty*`
 * control. The server assigns the parent's full quantity to it (see
 * `renderSoleChildOption`). That child is active whenever the parent is in the
 * cart, even without a quantity control. */
export const soleChildId = (parentId: string): string | null => {
  const sole = document.querySelector<HTMLElement>(
    `[data-sole-parent="${parentId}"]`,
  );
  return sole === null ? null : sole.getAttribute("data-sole-child");
};

/** Every parent id with a rendered child selector on the page. */
export const childSelectorParentIds = (): string[] => {
  const ids: string[] = [];
  for (const fieldset of document.querySelectorAll<HTMLElement>(
    "fieldset.child-selector[data-parent-id]",
  )) {
    ids.push(fieldset.dataset.parentId!);
  }
  return ids;
};

/** Every package count selector on the page (`packageQuantity<groupId>` —
 * a page can sell several bundles). */
const packageQuantitySelectors = (): HTMLSelectElement[] => [
  ...document.querySelectorAll<HTMLSelectElement>('[name^="packageQuantity"]'),
];

/** One selector's members, parsed from its `data-package-members` attribute
 * (`<listingId>:<fixedQty>` pairs — how many units of each member ONE bundle
 * books). */
const selectorMembers = (
  selector: HTMLSelectElement,
): { id: string; fixedQty: number }[] =>
  (selector.getAttribute("data-package-members") ?? "")
    .split(" ")
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      const [id = "", rawQty = ""] = entry.split(":");
      const fixedQty = Number.parseInt(rawQty, 10);
      return { fixedQty: Number.isNaN(fixedQty) ? 1 : fixedQty, id };
    });

/** Effective booked units for a parent across every booking path. Sums its
 * `quantity<parentId>` control and each package's fixed quantity times chosen
 * count. Matches the total required by the submit fold. */
export const parentUnits = (parentId: string): number => {
  const own = document.querySelector<HTMLSelectElement | HTMLInputElement>(
    `[name="quantity${parentId}"]`,
  );
  let units = own === null ? 0 : controlQty(own);
  for (const selector of packageQuantitySelectors()) {
    const count = controlQty(selector);
    if (count <= 0) continue;
    for (const member of selectorMembers(selector)) {
      if (member.id === parentId) units += member.fixedQty * count;
    }
  }
  return units;
};

/** True when the parent is in the cart: its own quantity control is positive,
 * or a package containing it is selected. */
export const parentInCart = (parentId: string): boolean =>
  parentUnits(parentId) > 0;

/** The member listing ids of every in-cart package: the ids encoded on each
 * count selector (`data-package-members`) whose chosen count is above zero.
 * Empty on package-less pages (no such selectors). */
export const selectedPackageMemberIds = (): string[] =>
  packageQuantitySelectors()
    .filter((selector) => controlQty(selector) > 0)
    .flatMap((selector) =>
      selectorMembers(selector).map((member) => member.id),
    );

/** The effective set of "active" listing ids: every page listing with quantity
 * > 0, plus every child given a positive `childQty*` under an in-cart parent.
 * Drives the question show/require machinery, so a child-only question is active
 * exactly when its child has a chosen quantity under an in-cart parent. */
export const selectedListingIds = (): Set<string> => {
  const ids = new Set<string>();
  for (const control of document.querySelectorAll<
    HTMLSelectElement | HTMLInputElement
  >('[name^="quantity"]')) {
    const id = listingIdOfQuantity(control);
    if (id !== null && quantityValue(id) > 0) ids.add(id);
  }
  // A package page offers only `packageQuantity`, with no per-member controls.
  // Submit derives each member's quantity from the package count. Selecting a
  // package activates every member so its scoped questions show and require.
  for (const id of selectedPackageMemberIds()) ids.add(id);
  for (const parentId of childSelectorParentIds()) {
    if (!parentInCart(parentId)) continue;
    for (const childId of chosenChildIds(parentId)) ids.add(childId);
    // A sole auto-selected child has no `childQty*` control, so it is active
    // purely by virtue of the parent being in the cart.
    const sole = soleChildId(parentId);
    if (sole !== null) ids.add(sole);
  }
  return ids;
};

/** Disable and zero a control, or re-enable it. Disabling a non-zero control
 * dispatches a `change` event because the change happens in code. Dependent
 * scripts (child-required, question-visibility, running total) then recompute.
 * Re-enabling or disabling an already-zero control does not fire the event. */
/** Fire a bubbling `change` event so dependent enhancement scripts recompute
 * after a programmatic edit to a control's value. */
export const fireChange = (
  control: HTMLSelectElement | HTMLInputElement,
): void => {
  control.dispatchEvent(new Event("change", { bubbles: true }));
};

export const setControlDisabled = (
  control: HTMLSelectElement | HTMLInputElement,
  disabled: boolean,
): void => {
  if (!disabled) {
    control.disabled = false;
    return;
  }
  const hadQuantity = control.value !== "0";
  control.disabled = true;
  control.value = "0";
  if (hadQuantity) {
    fireChange(control);
  }
};

/** Add a `change` listener to every control matching `selector`. */
export const onChangeOf = (selector: string, listener: () => void): void => {
  for (const control of document.querySelectorAll<
    HTMLSelectElement | HTMLInputElement
  >(selector)) {
    control.addEventListener("change", listener);
  }
};

/** Run `listener` when any control changes the active-listing set: quantity,
 * per-child quantity, or package count selectors. Package selectors activate
 * every member at once. */
export const onSelectionChange = (listener: () => void): void =>
  onChangeOf(
    '[name^="quantity"], [name^="childQty"], [name^="packageQuantity"]',
    listener,
  );

/** Shared init scaffold for parent/child enhancement scripts. No-ops when no
 * child selector exists. Otherwise runs `perParent` for each parent id once
 * now and on each `register` change. `initChildRequired` and `initChildCompat`
 * differ only in `register` and `perParent`. */
export const initParentSelectors = (
  register: (update: () => void) => void,
  perParent: (parentId: string) => void,
): void => {
  const parentIds = childSelectorParentIds();
  if (parentIds.length === 0) return;
  const update = (): void => {
    for (const parentId of parentIds) perParent(parentId);
  };
  register(update);
  update();
};
