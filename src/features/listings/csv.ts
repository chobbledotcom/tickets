// effects: pure
/**
 * Listings CSV export. Describes each listing column once (header + how to read
 * the cell) and hands the listings and columns to the pure {@link CSV.generate}.
 */

import { t } from "#i18n";
import { type Column, CSV } from "#shared/csv/index.ts";
import { toMajorUnits } from "#shared/currency/index.ts";
import {
  listingCategory,
  listingFilterLabel,
} from "#shared/listings/filter.ts";
import { requireValue } from "#shared/required-value.ts";
import { DEFAULT_TIMEZONE } from "#shared/timezone/default.ts";
import { formatDatetimeShortInTz } from "#shared/timezone/index.ts";
import { availableDayCounts, dayPriceFor, type ListingWithCount } from "#types";

/** Format a min–max price span (minor units), collapsing to a single value
 * when both ends are equal. */
const priceRange = (minMinor: number, maxMinor: number): string =>
  minMinor === maxMinor
    ? toMajorUnits(minMinor)
    : `${toMajorUnits(minMinor)}–${toMajorUnits(maxMinor)}`;

/** The export's Price cell. For a customisable-days listing it shows the range
 * of configured day prices — what checkout actually charges via `dayPriceFor`,
 * regardless of any legacy base `unit_price`. For a pay-what-you-want listing
 * it shows the span from the base price up to `max_price`. The base-zero case
 * is then not reported as Free. Otherwise it shows the unit price, or
 * "Free" when genuinely free. */
const listingPriceLabel = (l: ListingWithCount): string => {
  const dayPrices = availableDayCounts(l).map((n) =>
    requireValue(dayPriceFor(l, n), "Available day count has a day price"),
  );
  if (dayPrices.length > 0) {
    return priceRange(Math.min(...dayPrices), Math.max(...dayPrices));
  }
  if (l.canPayMore) return priceRange(l.unitPrice, l.maxPrice);
  return l.unitPrice > 0 ? toMajorUnits(l.unitPrice) : t("listings_table.free");
};

/** Ordered listing CSV columns. Built per call so the active locale applies. */
/* jscpd:ignore-start -- declarative CSV column table */
const listingColumns = (tz: string): Column<ListingWithCount>[] => [
  { header: t("common.name"), value: (l) => l.name },
  {
    header: t("common.status"),
    value: (l) => (l.active ? t("common.active") : t("common.inactive")),
  },
  {
    header: t("csv.col.type"),
    value: (l) => listingFilterLabel(listingCategory(l)),
  },
  { header: t("csv.col.attendees"), value: (l) => String(l.attendeeCount) },
  { header: t("csv.col.capacity"), value: (l) => String(l.maxAttendees) },
  { header: t("csv.col.tickets"), value: (l) => String(l.ticketsCount) },
  { header: t("csv.col.revenue"), value: (l) => toMajorUnits(l.income) },
  { header: t("csv.col.price"), value: listingPriceLabel },
  {
    header: t("common.date"),
    // listing.date is a UTC ISO timestamp. Show the date and time in the
    // configured timezone (the raw UTC string can be the wrong day).
    value: (l) => (l.date ? formatDatetimeShortInTz(l.date, tz) : ""),
  },
  { header: t("listings_table.location"), value: (l) => l.location },
  {
    header: t("common.created"),
    value: (l) => new Date(l.created).toISOString(),
  },
  { header: t("common.description"), value: (l) => l.description },
];
/* jscpd:ignore-end */

/** Generate CSV content for a set of listings (one row per listing). The Date
 * column is rendered in `tz` (the site's configured timezone). */
export const generateListingsCsv = (
  listings: ListingWithCount[],
  tz: string = DEFAULT_TIMEZONE,
): string => CSV.generate(listings, listingColumns(tz));
