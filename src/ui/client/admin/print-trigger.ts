// effects: pure
/// <reference lib="dom" />

import { clickDelegate } from "#src/ui/client/dom.ts";

/** Open the browser print dialog when any `[data-print-trigger]` control is clicked. */
export const initPrintTriggers = clickDelegate("[data-print-trigger]", () =>
  window.print(),
);
