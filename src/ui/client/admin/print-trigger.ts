// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Open the browser print dialog when a print button is clicked. */
export const initPrintTriggers = (): void => {
  for (const el of document.querySelectorAll<HTMLElement>(
    "[data-print-trigger]",
  )) {
    el.addEventListener("click", () => window.print());
  }
};
