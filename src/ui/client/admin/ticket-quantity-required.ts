// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Block submission of the public ticket form when no tickets are selected.
 *
 * Mirrors the server-side check in processSubmission so users get immediate
 * feedback instead of a redirect that loses their typed contact details.
 *
 * Fails open: if anything unexpected happens the form is allowed through and
 * the server-side validation handles it. */
import { stateCell } from "#shared/fp-cells.ts";

type QuantityInput = HTMLSelectElement | HTMLInputElement;

/** A listing quantity or a package count: `quantity<id>` or
 *  `packageQuantity<groupId>`. */
const TICKET_QUANTITY_NAME = /^(quantity|packageQuantity)\d+$/;

const selectedTicketQuantity = (inputs: QuantityInput[]): number =>
  inputs.reduce((total, input) => {
    const raw = input.value.trim();
    const value = /^\d+$/.test(raw) ? Number(raw) : 0;
    return Number.isSafeInteger(value) && value > 0 ? total + value : total;
  }, 0);

const buildErrorBanner = (form: HTMLFormElement): HTMLDivElement => {
  const errorEl = document.createElement("div");
  errorEl.className = "error";
  errorEl.setAttribute("role", "alert");
  errorEl.textContent = "Please select at least one ticket";
  form.insertBefore(errorEl, form.firstChild);
  return errorEl;
};

export const initTicketQuantityRequired = (): void => {
  const forms = document.querySelectorAll<HTMLFormElement>("form");
  for (const form of forms) {
    const qtyInputs = [
      ...form.querySelectorAll<QuantityInput>(
        '[name^="quantity"], [name^="packageQuantity"]',
      ),
    ].filter((input) => TICKET_QUANTITY_NAME.test(input.name));
    if (qtyInputs.length === 0) continue;

    const errorEl = stateCell<HTMLDivElement | null>(null);

    const ensureBanner = (): HTMLDivElement => {
      const existing = errorEl.get();
      if (existing) return existing;
      const created = buildErrorBanner(form);
      errorEl.write(created);
      return created;
    };

    form.addEventListener("submit", (listing) => {
      if (selectedTicketQuantity(qtyInputs) > 0) return;

      listing.preventDefault();
      ensureBanner().scrollIntoView({ behavior: "smooth", block: "center" });
    });

    for (const input of qtyInputs) {
      input.addEventListener("change", () => {
        errorEl.get()?.remove();
        errorEl.write(null);
      });
    }
  }
};
