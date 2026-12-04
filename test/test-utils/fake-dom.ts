/** Minimal fake DOM for the booking-page client scripts.
 *
 * The client enhancement modules query a small, fixed vocabulary of selectors
 * (`[name^="quantity"]`, `[name^="childQty<parentId>_"]`,
 * `fieldset.child-selector[data-parent-id]`, `.custom-question[data-listing-ids]`,
 * control-type lists inside a question, …). Rather than pull in a full DOM, this
 * builds plain element objects and a `document` whose query methods interpret
 * those selectors, so tests assert real outcomes (a control's `required`/`hidden`
 * flag flips) the way the existing custom-question-visibility test does. */

export type FakeElement = {
  tag: string;
  classes: Set<string>;
  attrs: Map<string, string>;
  /** Form-control state the scripts read/write. */
  type?: string | undefined;
  value: string;
  checked: boolean;
  required: boolean;
  disabled: boolean;
  hidden: boolean;
  readOnly: boolean;
  /** The enclosing `<form>` element, linked by {@link installFakeDom}. */
  form: FakeElement | null;
  textContent: string;
  dataset: Record<string, string>;
  children: FakeElement[];
  replaceChildren: (...next: FakeElement[]) => void;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  /** Add (force=true) or remove (force=false) a boolean-ish attribute, mirroring
   * the DOM `Element.toggleAttribute(name, force)` the scripts use to flag a
   * sole-child block incompatible. */
  toggleAttribute: (name: string, force: boolean) => void;
  querySelector: (selector: string) => FakeElement | null;
  querySelectorAll: (selector: string) => FakeElement[];
  addEventListener: (
    event: string,
    listener: (event?: unknown) => void,
  ) => void;
  /** Dispatch a real `Event` to the registered listeners (the production scripts
   * call this to notify dependents). Returns true like the DOM API. */
  dispatchEvent: (event: Event) => boolean;
  /** Fire registered listeners by name, passing `arg` as the event
   * (test-only convenience — pass `{ key, preventDefault }`-shaped objects). */
  dispatch: (event: string, arg?: unknown) => void;
};

export type ElementSpec = {
  tag?: string;
  class?: string;
  name?: string;
  type?: string;
  value?: string;
  checked?: boolean;
  required?: boolean;
  disabled?: boolean;
  hidden?: boolean;
  data?: Record<string, string> | undefined;
  children?: ElementSpec[];
};

/** A parsed simple selector clause (one comma-separated alternative). */
type Clause = {
  tag?: string | undefined;
  class?: string | undefined;
  type?: string | undefined;
  namePrefix?: string | undefined;
  nameExact?: string | undefined;
  dataKey?: string | undefined;
  dataValue?: string | undefined;
  checked: boolean;
};

const parseClause = (raw: string): Clause => {
  const clause: Clause = { checked: false };
  let rest = raw.trim();
  if (rest.endsWith(":checked")) {
    clause.checked = true;
    rest = rest.slice(0, -":checked".length);
  }
  const tagMatch = rest.match(/^[a-z]+/);
  if (tagMatch) {
    clause.tag = tagMatch[0];
    rest = rest.slice(tagMatch[0].length);
  }
  for (const m of rest.matchAll(/\.([a-z-]+)/g)) clause.class = m[1];
  const prefix = rest.match(/\[name\^="([^"]+)"\]/);
  if (prefix) clause.namePrefix = prefix[1];
  const exact = rest.match(/\[name="([^"]+)"\]/);
  if (exact) clause.nameExact = exact[1];
  const typeAttr = rest.match(/\[type="([^"]+)"\]/);
  if (typeAttr) clause.type = typeAttr[1];
  const dataAttrValue = rest.match(/\[data-([a-z-]+)="([^"]+)"\]/);
  if (dataAttrValue) {
    clause.dataKey = dataAttrValue[1];
    clause.dataValue = dataAttrValue[2];
  } else {
    const dataAttr = rest.match(/\[data-([a-z-]+)\]/);
    if (dataAttr) clause.dataKey = dataAttr[1];
  }
  return clause;
};

const matchesName = (el: FakeElement, clause: Clause): boolean => {
  const name = el.attrs.get("name") ?? "";
  if (clause.namePrefix && !name.startsWith(clause.namePrefix)) return false;
  if (clause.nameExact && name !== clause.nameExact) return false;
  return true;
};

const matchesData = (el: FakeElement, clause: Clause): boolean => {
  if (!clause.dataKey) return true;
  const dataVal = el.getAttribute(`data-${clause.dataKey}`);
  if (dataVal === null) return false;
  return clause.dataValue === undefined || dataVal === clause.dataValue;
};

const matchesClause = (el: FakeElement, clause: Clause): boolean => {
  if (clause.tag && el.tag !== clause.tag) return false;
  if (clause.class && !el.classes.has(clause.class)) return false;
  if (clause.type && el.type !== clause.type) return false;
  if (clause.checked && !el.checked) return false;
  return matchesName(el, clause) && matchesData(el, clause);
};

const matchesSelector = (el: FakeElement, selector: string): boolean => {
  // Real DOM query methods throw a SyntaxError on an empty selector.
  if (!selector.trim()) throw new SyntaxError("empty selector");
  return selector.split(",").some((alt) => matchesClause(el, parseClause(alt)));
};

const datasetKey = (attr: string): string =>
  attr.replace(/^data-/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase());

const makeAttributeOps = (
  attrs: Map<string, string>,
  dataset: Record<string, string>,
): Pick<
  FakeElement,
  "removeAttribute" | "setAttribute" | "toggleAttribute"
> => {
  const setAttribute: FakeElement["setAttribute"] = (name, value) => {
    attrs.set(name, value);
    if (name.startsWith("data-")) dataset[datasetKey(name)] = value;
  };
  const removeAttribute: FakeElement["removeAttribute"] = (name) => {
    attrs.delete(name);
    if (name.startsWith("data-")) delete dataset[datasetKey(name)];
  };
  return {
    removeAttribute,
    setAttribute,
    toggleAttribute: (name, force) => {
      if (force) {
        setAttribute(name, "");
        return;
      }
      removeAttribute(name);
    },
  };
};

const makeElementData = (
  spec: ElementSpec,
): { attrs: Map<string, string>; dataset: Record<string, string> } => {
  const attrs = new Map<string, string>();
  if (spec.name !== undefined) attrs.set("name", spec.name);
  const dataset: Record<string, string> = {};
  for (const [key, value] of Object.entries(spec.data ?? {})) {
    const attr = `data-${key.replace(
      /[A-Z]/g,
      (letter) => `-${letter.toLowerCase()}`,
    )}`;
    attrs.set(attr, value);
    dataset[datasetKey(attr)] = value;
  }
  return { attrs, dataset };
};

const makeElement = (spec: ElementSpec): FakeElement => {
  const listeners = new Map<string, ((event?: unknown) => void)[]>();
  const { attrs, dataset } = makeElementData(spec);
  const children = (spec.children ?? []).map(makeElement);
  const { removeAttribute, setAttribute, toggleAttribute } = makeAttributeOps(
    attrs,
    dataset,
  );
  const el: FakeElement = {
    addEventListener: (event, listener) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    },
    attrs,
    checked: spec.checked ?? false,
    children,
    classes: new Set(spec.class ? spec.class.split(" ") : []),
    dataset,
    disabled: spec.disabled ?? false,
    dispatch: (event, arg) => {
      for (const listener of listeners.get(event) ?? []) listener(arg);
    },
    dispatchEvent: (event) => {
      for (const listener of listeners.get(event.type) ?? []) listener(event);
      return true;
    },
    form: null,
    getAttribute: (name) => attrs.get(name) ?? null,
    hidden: spec.hidden ?? false,
    querySelector: (selector) =>
      collect(children).find((c) => matchesSelector(c, selector)) ?? null,
    querySelectorAll: (selector) =>
      collect(children).filter((c) => matchesSelector(c, selector)),
    readOnly: false,
    removeAttribute,
    replaceChildren: (...next) => {
      children.length = 0;
      children.push(...next);
    },
    required: spec.required ?? false,
    setAttribute,
    tag: spec.tag ?? "input",
    textContent: "",
    toggleAttribute,
    type: spec.type,
    value: spec.value ?? "",
  };
  return el;
};

const collect = (roots: FakeElement[]): FakeElement[] => {
  const all: FakeElement[] = [];
  const walk = (el: FakeElement): void => {
    all.push(el);
    for (const child of el.children) walk(child);
  };
  for (const root of roots) walk(root);
  return all;
};

/** Booking-form element-spec builders shared by the client-script tests. */
export const quantitySpec = (id: string, value: string): ElementSpec => ({
  name: `quantity${id}`,
  tag: "select",
  value,
});

/** One package's `name="packageQuantity<groupId>"` count selector (a page can
 * sell several bundles), carrying its members in `data-package-members` as
 * space-separated `<listingId>:<fixedQty>` pairs (e.g. "7:2 8:1") so the
 * active-listing set picks up every member once the package is chosen (even
 * when members render no rows) and the child scripts know how many units one
 * bundle books of each member. A bare `<listingId>` entry defaults to ×1. */
export const packageSelectorSpec = (
  members: string[],
  value: string,
  groupId = "3",
): ElementSpec => ({
  data: { packageMembers: members.join(" ") },
  name: `packageQuantity${groupId}`,
  tag: "select",
  value,
});

/** An auto-hidden parent quantity (`<input type="hidden" name="quantity<id>"
 * value="1">`), the shape a single-parent sole-child page renders when the
 * quantity selector is suppressed (`hideQuantity`). Defaults to "1", matching the
 * server template, so a test can assert it is restored after a compatible
 * selection returns. */
export const hiddenQuantitySpec = (id: string, value = "1"): ElementSpec => ({
  name: `quantity${id}`,
  tag: "input",
  type: "hidden",
  value,
});

/** A parent's child-selector fieldset. A PACKAGE member parent has no own
 * quantity control: the client derives its booked units from each package
 * selector's `data-package-members` `<listingId>:<fixedQty>` pairs × the chosen
 * count, so the fieldset itself carries only the parent id. */
export const childSelectorSpec = (parentId: string): ElementSpec => ({
  class: "child-selector",
  data: { parentId },
  tag: "fieldset",
});

/** The date/span compatibility attributes a bookable child carries.
 * `data-child-dates` is the span-keyed wire shape `span:d,d|span:d,d`
 * (`encodeChildDatesByDayCount`). `dates` is given as span → dates (a single span when
 * the parent is fixed-duration); a flat `string[]` is sugar for one span "1".
 * `spans` are the supported day counts. */
export type ChildCompat = {
  dates?: string[] | Record<string, string[]>;
  spans?: number[];
};

/** Encode the `data-child-dates` attribute value from a {@link ChildCompat}
 * `dates` spec, mirroring the server's `encodeChildDatesByDayCount`. */
const encodeCompatDates = (
  dates: string[] | Record<string, string[]>,
): string =>
  Array.isArray(dates)
    ? `1:${dates.join(",")}`
    : Object.entries(dates)
        .map(([span, ds]) => `${span}:${ds.join(",")}`)
        .join("|");

const compatData = (
  childId: string,
  compat: ChildCompat,
): Record<string, string> => ({
  childQty: childId,
  ...(compat.dates && { childDates: encodeCompatDates(compat.dates) }),
  ...(compat.spans && { childSpans: compat.spans.join(",") }),
});

/** A per-child quantity select (`childQty<parentId>_<childId>`), the per-unit
 * selection control that replaced the old radio. `value` is the chosen quantity
 * (default "0"); a disabled control models a sold-out child.
 *
 * `compat` adds the date/span compatibility attributes the server emits for a
 * BOOKABLE child: `data-child-qty` (the JS-managed marker) plus the
 * optional `data-child-dates` / `data-child-spans`. A server-disabled (sold-out)
 * child renders WITHOUT `data-child-qty`, so omit `compat` to model one. */
export const childQtySpec = (
  parentId: string,
  childId: string,
  value = "0",
  disabled = false,
  compat?: ChildCompat,
): ElementSpec => ({
  data: compat ? compatData(childId, compat) : undefined,
  disabled,
  name: `childQty${parentId}_${childId}`,
  tag: "select",
  value,
});

/** A sole auto-selected child's informational marker (`renderSoleChildOption`):
 * a `data-sole-parent`/`data-sole-child` element with NO `childQty*` control,
 * so the active-listing set must pick it up from the parent being in the cart
 * alone. `compat` adds the same `data-child-dates` / `data-child-spans`
 * the server now emits on the marker so the compatibility script can flag the
 * parent when the sole child can't serve the selection. */
export const soleChildSpec = (
  parentId: string,
  childId: string,
  compat?: ChildCompat,
): ElementSpec => ({
  class: "child-option child-sole",
  data: {
    soleChild: childId,
    soleParent: parentId,
    ...(compat?.dates && { childDates: encodeCompatDates(compat.dates) }),
    ...(compat?.spans && { childSpans: compat.spans.join(",") }),
  },
  tag: "p",
});

/** The page-level `name="date"` daily-listing date selector. */
export const dateSpec = (value = ""): ElementSpec => ({
  name: "date",
  tag: "select",
  value,
});

/** The page-level `name="dayCount"` span selector. */
export const dayCountSpec = (value = ""): ElementSpec => ({
  name: "dayCount",
  tag: "select",
  value,
});

/** The per-parent "X of Q chosen" hint span the JS updates. */
export const childHintSpec = (parentId: string): ElementSpec => ({
  data: { childHint: parentId },
  tag: "span",
});

export const childPriceSpec = (
  parentId: string,
  childId: string,
): ElementSpec => ({
  name: `childPrice${parentId}_${childId}`,
  required: false,
  tag: "input",
  type: "text",
});

const originalDocument = globalThis.document;

/** Link each element's `.form` to its nearest ancestor `<form>`. */
const linkForms = (roots: FakeElement[]): void => {
  const walk = (el: FakeElement, form: FakeElement | null): void => {
    el.form = el.tag === "form" ? el : form;
    for (const child of el.children) walk(child, el.form);
  };
  for (const root of roots) walk(root, null);
};

/** Install a fake `document` whose body is the given element specs, returning
 * the built root elements. Call `restoreDocument()` in test teardown. */
export const installFakeDom = (specs: ElementSpec[]): FakeElement[] => {
  const roots = specs.map(makeElement);
  linkForms(roots);
  const all = collect(roots);
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: (tag: string) => {
        // Real DOM throws an InvalidCharacterError on an empty tag name.
        if (!tag) throw new Error("invalid tag name");
        return makeElement({ tag });
      },
      querySelector: (selector: string) =>
        all.find((el) => matchesSelector(el, selector)) ?? null,
      querySelectorAll: (selector: string) =>
        all.filter((el) => matchesSelector(el, selector)),
    } as unknown as Document,
  });
  return roots;
};

/** Restore the real `document`. Safe to call when none was installed. */
export const restoreDocument = (): void => {
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: originalDocument,
  });
};

/** Find a {@link FakeElement} in `roots` by its `name` attribute. */
export const byName = (roots: FakeElement[], name: string): FakeElement =>
  roots.find((root) => root.attrs.get("name") === name)!;
