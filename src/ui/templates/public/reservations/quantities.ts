// effects: pure

import { quantityBelowMin } from "#booking/model.ts";
import {
  childQuantityFieldName,
  packageQuantityFieldName,
  quantityFieldName,
} from "#booking/tree.ts";
import { t } from "#i18n";
import {
  savedFormValue,
  savedFormValueOrNull,
} from "#shared/forms/saved-data.ts";
import { monthsPerUnitOf, resolvePurchaseUnit } from "#shared/purchase-unit.ts";
import { parseNonNegativeInt } from "#shared/validation/number.ts";
import type { ListingWithCount } from "#types";
import type { TicketPrefill } from "./types.ts";

/** The listing facts a month labeler reads: which kind of plan it is and the
 *  term each of its units buys. */
type MonthsListing = Pick<
  ListingWithCount,
  "assignBuiltSite" | "initialSiteMonths" | "monthsPerUnit"
>;

/** The months one priced unit buys, or undefined when a count is plain. The
 *  shared resolver decides. One unit of a plan prices its whole initial term.
 *  A renewal page prices the same listings by their months per unit. */
export const pricedMonthsForListing = (
  listing: MonthsListing,
  renewal?: boolean | undefined,
): number | undefined =>
  monthsPerUnitOf(resolvePurchaseUnit(listing, { renewal: renewal === true }));

export const monthLabelsForListing = (
  listing: MonthsListing,
  renewal?: boolean | undefined,
): ((count: number) => string) | undefined => {
  const monthsEach = pricedMonthsForListing(listing, renewal);
  return monthsEach === undefined
    ? undefined
    : (count) => t("public.ticket.month_option", { count: count * monthsEach });
};

/** An `<option>` list for a quantity selector: none (0), then `minimum..max`,
 *  with `selected` chosen. `minimum` defaults to 1, which keeps the plain
 *  `0..max` list. `labelFor` names what each count buys (default: the count). */
export const quantityOptions = (
  max: number,
  selected: number | null,
  labelFor: (count: number) => string = String,
  minimum = 1,
): string =>
  [
    0,
    ...Array.from(
      { length: Math.max(0, max - minimum + 1) },
      (_, i) => i + minimum,
    ),
  ]
    .map(
      (n) =>
        `<option value="${n}"${
          n === selected ? " selected" : ""
        }>${labelFor(n)}</option>`,
    )
    .join("");

/** A stale choice needs a new decision, not a smaller order. */
export const quantitySelect = (
  field: string,
  max: number,
  choice: QuantityChoice,
  attributes = "",
  minimum = 1,
  labelFor?: (count: number) => string,
): string => {
  const selected = needsChoice(choice) ? null : choice;
  const prompt =
    selected === null
      ? `<option value="" selected>${t("public.ticket.choose_quantity_again")}</option>`
      : "";
  return `<select name="${field}"${attributes}${prompt ? " required" : ""}>${prompt}${quantityOptions(max, selected, labelFor, minimum)}</select>`;
};

/** A stale order keeps answers for tickets that the buyer can still choose. */
type QuantityChoice = number | { keepAnswers: number };

const needsChoice = (choice: QuantityChoice) => typeof choice !== "number";

export const answerCount = (choice: QuantityChoice): number =>
  needsChoice(choice) ? choice.keepAnswers : choice;

const savedQuantity = (
  field: string,
  max: number,
  fallback: number,
  minimum = 1,
): QuantityChoice => {
  const saved = savedFormValue(field);
  const count = saved === "" ? fallback : (parseNonNegativeInt(saved) ?? 0);
  return count > max || quantityBelowMin(count, minimum)
    ? { keepAnswers: saved === "" ? 0 : Math.min(count, max) }
    : count;
};

export const restoredQuantity = (
  listingId: number,
  prefill: TicketPrefill | undefined,
  maxPurchasable: number,
  minQuantity: number,
): QuantityChoice => {
  const count = Math.max(0, prefill?.quantity ?? 0);
  return savedQuantity(
    quantityFieldName(listingId),
    maxPurchasable,
    prefill?.exactQuantity ? count : Math.min(count, maxPurchasable),
    minQuantity,
  );
};

export const restoredPackageQuantity = (
  groupId: number,
  limit: number,
  bundleMinimum = 1,
): QuantityChoice =>
  savedQuantity(
    packageQuantityFieldName(groupId),
    limit,
    limit < bundleMinimum ? 0 : bundleMinimum,
    bundleMinimum,
  );

/** True when the solo 1-ticket input matches any submitted or prefilled count. */
export const canHideSoloQuantity = (
  listingId: number,
  prefill: TicketPrefill | undefined,
): boolean => {
  const saved = savedFormValueOrNull(quantityFieldName(listingId));
  if (saved !== null) return saved === "1";
  return (prefill?.quantity ?? 1) === 1;
};

export const restoredChildQty = (
  parentId: number,
  childId: number,
  max: number,
): QuantityChoice =>
  savedQuantity(childQuantityFieldName(parentId, childId), max, 0);
