/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// effects: pure
/**
 * Progressive enhancement for the listing rows of the add-attendee form.
 *
 * - Each agreed-price box shows only while its row books a quantity. A hidden
 *   box is also disabled, so a stale value is not sent.
 * - A running total shows what the attendee will owe. It uses the server's own
 *   billing, tax and money code, so it cannot disagree with the saved booking.
 *
 * Without JavaScript every price box shows and the total stays hidden.
 */

import * as v from "valibot";
import { formatMinorUnits } from "#shared/currency-format.ts";
import { assessBillRows, type BillRow } from "#shared/manual-add-bill.ts";
import { TaxPolicySchema } from "#shared/tax/types.ts";
import { nonNegativeMinorUnitsOr } from "#shared/validation/money-schema.ts";
import { parseNonNegativeInt } from "#shared/validation/number.ts";
import { requiredAttribute, requiredChild } from "#src/ui/client/dom.ts";

/** The controls of one listing row that the total reads. */
type RowControls = {
  listingId: number;
  usualPrice: number;
  quantity: HTMLInputElement;
  noQuantity: HTMLInputElement;
  price: HTMLInputElement;
};

/** A whole number the server wrote into a row attribute. */
const numberAttribute = (row: Element, name: string): number => {
  const value = parseNonNegativeInt(requiredAttribute(row, name));
  if (value === null) throw new Error(`Not a whole number: ${name}`);
  return value;
};

const rowControls = (row: HTMLTableRowElement): RowControls => ({
  listingId: numberAttribute(row, "data-listing-id"),
  noQuantity: requiredChild(row, ".no-quantity-toggle"),
  price: requiredChild(row, ".line-price"),
  quantity: requiredChild(row, ".line-qty"),
  usualPrice: numberAttribute(row, "data-usual-price"),
});

/** The quantity a row books. A ticked "No quantity" box books none, as the
 *  server reads it, and a box being typed into counts as none until valid. */
const bookedQuantity = (row: RowControls): number =>
  row.noQuantity.checked ? 0 : (parseNonNegativeInt(row.quantity.value) ?? 0);

/** Show the row's price box only while it books a quantity, and read the
 *  row for the bill. An agreed price that is not valid yet bills the usual
 *  price. The server refuses it on save. */
const syncRow =
  (parsePrice: (raw: string) => number | null) =>
  (row: RowControls): BillRow => {
    const quantity = bookedQuantity(row);
    const shown = quantity >= 1;
    // single-assignment-ignore: the DOM shows state through element properties
    row.price.hidden = !shown;
    // single-assignment-ignore: the DOM shows state through element properties
    row.price.disabled = !shown;
    return {
      agreedPrice: shown ? parsePrice(row.price.value) : null,
      listingId: row.listingId,
      quantity,
      usualPrice: row.usualPrice,
    };
  };

export const initAttendeeTotal = (): void => {
  const total = document.querySelector<HTMLElement>("[data-attendee-total]");
  if (!total) return;
  const form = total.closest("form");
  if (!form) throw new Error("The attendee total is outside its form");
  const currency = requiredAttribute(total, "data-currency");
  const policy = v.parse(
    TaxPolicySchema,
    JSON.parse(requiredAttribute(total, "data-tax-policy")),
  );
  const output = requiredChild<HTMLOutputElement>(total, "output");
  const rows = Array.from(
    form.querySelectorAll<HTMLTableRowElement>("tr[data-usual-price]"),
    rowControls,
  );
  const readRow = syncRow(nonNegativeMinorUnitsOr(null, () => currency));
  const format = formatMinorUnits(currency);

  const update = (): void => {
    // single-assignment-ignore: the DOM shows state through element properties
    output.textContent = format(
      assessBillRows(rows.map(readRow), policy).total,
    );
  };

  update();
  // single-assignment-ignore: the DOM shows state through element properties
  total.hidden = false;
  form.addEventListener("input", update);
  form.addEventListener("change", update);
};
