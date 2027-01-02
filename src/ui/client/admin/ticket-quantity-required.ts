// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Block submission of the public ticket form when no tickets are selected.
 *
 * Mirrors the server-side check in prepareOrder so users get immediate
 * feedback instead of a redirect that loses their typed contact details.
 *
 * Fails open: if anything unexpected happens the form is allowed through and
 * the server-side validation handles it. */
import { sumOf } from "#fp";
import { stateCell } from "#shared/fp/cells.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import {
  enhanceAll,
  requiredAttribute,
  textElement,
} from "#src/ui/client/dom.ts";

type QuantityInput = HTMLSelectElement | HTMLInputElement;

/** A listing quantity or a package count: `quantity<id>` or
 *  `packageQuantity<groupId>`. */
const TICKET_QUANTITY_NAME = /^(quantity|packageQuantity)\d+$/;

const selectedTicketQuantity = sumOf(
  (input: QuantityInput) => parsePositiveInt(input.value) ?? 0,
);

const buildErrorBanner = (
  form: HTMLFormElement,
  message: string,
): HTMLDivElement => {
  const errorEl = textElement("div", message, "error");
  errorEl.setAttribute("role", "alert");
  form.insertBefore(errorEl, form.firstChild);
  return errorEl;
};

export const initTicketQuantityRequired = enhanceAll<HTMLFormElement>(
  "form[data-ticket-order]",
  (form) => {
    const qtyInputs = [
      ...form.querySelectorAll<QuantityInput>(
        '[name^="quantity"], [name^="packageQuantity"]',
      ),
    ].filter((input) => TICKET_QUANTITY_NAME.test(input.name));
    if (qtyInputs.length === 0) return;

    const message = requiredAttribute(form, "data-quantity-error");
    const errorEl = stateCell<HTMLDivElement | null>(null);

    const ensureBanner = (): HTMLDivElement => {
      const current = errorEl.get();
      if (current !== null) return current;
      const created = buildErrorBanner(form, message);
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
  },
);
