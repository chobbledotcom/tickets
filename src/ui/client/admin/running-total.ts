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

import { setDomProps } from "#src/ui/client/dom.ts";
import {
  createCoalescedRunner,
  createTimerSlot,
} from "#src/ui/client/lifecycle.ts";
import { formSearchParams } from "./form-params.ts";

const PII_FIELDS = ["name", "email", "phone", "address", "specialInstructions"];

const RECALC_DELAY_MS = 250;

/** Build the request body from the form, dropping PII and file entries. */
const pricingBody = (form: HTMLFormElement): URLSearchParams =>
  formSearchParams(form, (key) => !PII_FIELDS.includes(key));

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

  const timer = createTimerSlot();
  const render = createCoalescedRunner(async () => {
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
  });

  const schedule = (): void => {
    timer.schedule(() => {
      void render();
    }, RECALC_DELAY_MS);
  };

  form.addEventListener("input", schedule);
  form.addEventListener("change", schedule);
  void render();
};
