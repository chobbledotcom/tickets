// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Booking-form running total.
 *
 * Progressively enhances the "show total" button into an inline fetch. Without
 * JS, the button POSTs the booking inputs to /calculate and opens the rendered
 * summary in a new tab. The inline fetch drops the summary into the page and
 * re-runs whenever the form changes. PII fields are stripped from the request:
 * a quote only needs the pricing inputs, and the server ignores contact
 * details anyway. */

import { recordCell } from "#shared/fp-cells.ts";
import { setDomProps } from "#src/ui/client/dom.ts";

const PII_FIELDS = ["name", "email", "phone", "address", "specialInstructions"];

const RECALC_DELAY_MS = 250;

/** Build the request body from the form, dropping PII and file entries. */
const pricingBody = (form: HTMLFormElement): URLSearchParams => {
  const params = new URLSearchParams();
  for (const [key, value] of new FormData(form).entries()) {
    if (typeof value === "string" && !PII_FIELDS.includes(key)) {
      params.append(key, value);
    }
  }
  return params;
};

export const initRunningTotal = (): void => {
  const button = document.querySelector<HTMLButtonElement>(
    "[data-running-total]",
  );
  const output = document.querySelector<HTMLElement>(
    "[data-running-total-output]",
  );
  const form = button?.form;
  if (!button || !output || !form) return;

  // The calculate endpoint to post to (the button's no-JS new-tab target).
  const action = button.formAction;
  // Take over the form submit: render inline instead of opening a new tab.
  // With JS the total updates live, so the button is redundant. Hide it via
  // the shared .hidden class and show the inline summary instead. One or the
  // other, rather than both.
  setDomProps(button, { type: "button" });
  button.classList.add("hidden");

  const state = recordCell<{
    inFlight: boolean;
    queued: boolean;
    timer: ReturnType<typeof setTimeout> | undefined;
  }>({ inFlight: false, queued: false, timer: undefined });

  const render = async (): Promise<void> => {
    if (state.get().inFlight) {
      state.patch({ queued: true });
      return;
    }
    state.patch({ inFlight: true });
    try {
      do {
        state.patch({ queued: false });
        try {
          const response = await fetch(action, {
            body: pricingBody(form),
            method: "POST",
          });
          output.innerHTML = await response.text();
        } catch {
          // A network hiccup leaves the previous total in place rather than
          // flashing an error mid-typing.
        }
      } while (state.get().queued);
    } finally {
      state.patch({ inFlight: false });
    }
  };

  const schedule = (): void => {
    clearTimeout(state.get().timer);
    state.patch({ timer: setTimeout(render, RECALC_DELAY_MS) });
  };

  form.addEventListener("input", schedule);
  form.addEventListener("change", schedule);
  void render();
};
