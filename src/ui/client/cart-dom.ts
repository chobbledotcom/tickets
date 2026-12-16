// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * The order widget's DOM parts: the element factories its rows and chrome
 * share, plus the scoped styles for its shadow root. The parts are pure
 * element-in and element-out code. The controller in `order.ts` owns the
 * cart state and the storage behind it.
 */

import { createButton, createElement, labeledButton } from "./dom.ts";

/** Set an element's text content if the element exists (escaping-safe). */
export const setText = (el: Element | null, text: string): void => {
  if (el) el.textContent = text;
};

/** Create an element with text content and an optional class name. */
export const textElement = <Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  text: string,
  className?: string,
): HTMLElementTagNameMap[Tag] => {
  const el = document.createElement(tag);
  if (className !== undefined) el.className = className;
  el.textContent = text;
  return el;
};

/** Build one cart row: its name, its price label, and its stepper or remove control. */
export const buildCartRow = ({
  isPackage,
  name,
  onSetQuantity,
  priceText,
  quantity,
}: {
  isPackage: boolean;
  name: string;
  onSetQuantity: (next: number) => void;
  priceText: string;
  quantity: number;
}): HTMLElement => {
  const row = document.createElement("div");
  row.className = "row";
  row.append(
    textElement("span", name, "name"),
    textElement("span", priceText, "price"),
    isPackage
      ? buildRemovalOnly(() => onSetQuantity(0))
      : buildStepper(quantity, onSetQuantity),
  );
  return row;
};

/** Build a labeled `<button type="button">` wired to `onClick`. */
export const buildActionButton = (
  label: string,
  className: string,
  onClick: () => void,
): HTMLButtonElement => {
  const button = labeledButton(label, className);
  button.addEventListener("click", onClick);
  return button;
};

/** Briefly pulse the floating cart button when an item is added. */
export const bumpButton = (button: HTMLButtonElement): void => {
  button.animate(
    [
      { transform: "scale(1)" },
      { transform: "scale(1.15)" },
      { transform: "scale(1)" },
    ],
    { duration: 200 },
  );
};

/** Mount the shadow-DOM cart shell (floating button + modal dialog) on the page. */
export const buildCartShell = (
  onOpen: () => void,
): {
  bodyEl: HTMLDivElement;
  button: HTMLButtonElement;
  dialog: HTMLDialogElement;
  host: HTMLDivElement;
} => {
  const host = document.createElement("div");
  host.setAttribute("data-chobble-order", "");
  const root = host.attachShadow({ mode: "open" });
  applyStyles(root);
  const dialog = document.createElement("dialog");
  const bodyEl = document.createElement("div");
  dialog.appendChild(bodyEl);
  const button = buildButton(onOpen);
  dialog.addEventListener("close", () => button.focus());
  root.append(button, dialog);
  return { bodyEl, button, dialog, host };
};

const buildButton = (onOpen: () => void): HTMLButtonElement => {
  const button = createButton("cart-button");
  button.hidden = true;
  const count = document.createElement("span");
  count.className = "count";
  count.textContent = "0";
  const label = document.createElement("span");
  label.textContent = "Cart ";
  button.append(label, count);
  button.addEventListener("click", onOpen);
  return button;
};

/** The `.stepper` shell every row control shares: the row's own buttons, then
 *  the Remove button that runs `onRemove`. */
const buildStepperShell = (
  controls: HTMLElement[],
  onRemove: () => void,
): HTMLElement => {
  const wrap = document.createElement("span");
  wrap.className = "stepper";
  const remove = buildActionButton("Remove", "", onRemove);
  wrap.append(...controls, remove);
  return wrap;
};

const buildStepper = (
  quantity: number,
  onChange: (next: number) => void,
): HTMLElement => {
  /* jscpd:ignore-start -- plain DOM button creation coincidence */
  const stepButton = (
    symbol: string,
    label: string,
    delta: number,
  ): HTMLButtonElement => {
    const button = createElement("button", {
      textContent: symbol,
      type: "button",
    });
    button.setAttribute("aria-label", label);
    button.addEventListener("click", () => onChange(quantity + delta));
    return button;
  };
  /* jscpd:ignore-end */
  const dec = stepButton("−", "Decrease quantity", -1);
  const value = document.createElement("span");
  value.textContent = String(quantity);
  const inc = stepButton("+", "Increase quantity", 1);
  return buildStepperShell([dec, value, inc], () => onChange(0));
};

/** A package row's only control: the whole bundle leaves the cart, and the
 *  package page owns every other count. */
const buildRemovalOnly = (onRemove: () => void): HTMLElement =>
  buildStepperShell([], onRemove);

/** The cart widget's scoped CSS. */
const CART_STYLES = `
    .cart-button { position: fixed; right: 1rem; bottom: 1rem; padding: .75rem 1rem;
      border: 0; border-radius: 999px; background: #1a1a1a; color: #fff; cursor: pointer; }
    dialog { border: 0; border-radius: .5rem; box-sizing: border-box; padding: 1.25rem;
      width: min(calc(100vw - 2rem), 28rem); }
    .row { display: grid; grid-template-columns: minmax(0, 1fr) auto;
      gap: .35rem .75rem; align-items: center; padding: .4rem 0; }
    .name { overflow-wrap: anywhere; }
    .stepper { grid-column: 1 / -1; display: flex; align-items: center; gap: .35rem; }
    .stepper button { min-height: 2rem; min-width: 2rem; margin: 0; padding: .3rem .5rem; }
    .stepper button:last-child { margin-left: auto; }
    .subtotal { font-weight: 700; }
    .caveat { font-size: .85em; opacity: .8; }
    .continue { display: block; width: 100%; margin-top: .75rem; padding: .6rem;
      border: 0; border-radius: .35rem; background: #1a1a1a; color: #fff; cursor: pointer; }
    .close { display: block; width: 100%; margin-top: .5rem; padding: .5rem; }
  `;

/** Attach the cart's scoped styles as an in-memory stylesheet, so a strict
 *  host-page CSP never blocks them. */
const applyStyles = (root: ShadowRoot): void => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CART_STYLES);
  root.adoptedStyleSheets = [sheet];
};
