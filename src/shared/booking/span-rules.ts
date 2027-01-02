// effects: pure
/**
 * The declared span rules of booking. The one table says, per listing kind,
 * which spans it serves, which dates it can start, and which span a parent
 * books. Every surface derives its answers from this table: the booking
 * form's fold, the order gallery's judge, and the checkout availability
 * path. A new kind or a changed rule edits one place, and every consumer
 * learns it at once.
 *
 * Pure: no database, no settings. Callers hand in the listing row and the
 * active holidays.
 */

import * as v from "valibot";
import type { Holiday } from "#features/holidays/db.ts";
import {
  getBookableStartDates,
  isBookingRangeValid,
} from "#shared/dates/index.ts";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import {
  availableDayCounts,
  clampDurationDays,
  type DayPricedListing,
  type Listing,
} from "#types";

/** The three kinds of listing span rules. A standard listing has no span of
 * days, and its stock is a running total. A fixed daily listing books its
 * own duration. A customisable daily listing books the day count the buyer
 * picks. */
export const ChildKindSchema = v.picklist([
  "standard",
  "daily_fixed",
  "daily_customisable",
]);
export type ChildKind = v.InferOutput<typeof ChildKindSchema>;

/** Which kind of span rules a listing follows. The day-price flag decides
 * first: every span rule that follows a day count reads it before the
 * listing type, as the form always has. */
export const childKindOf = (
  listing: Pick<Listing, "customisableDays" | "listingType">,
): ChildKind => {
  if (listing.customisableDays) return "daily_customisable";
  return listing.listingType === "daily" ? "daily_fixed" : "standard";
};

export type ListingRangeState = Pick<
  Listing,
  "customisableDays" | "durationDays" | "listingType"
>;

/** A custom maximum does not change the days that customers chose.
 * A switch to a fixed stay applies even if it matches the old maximum. */
export const nextFixedDailyDuration = (
  stored: ListingRangeState,
  input: Pick<ListingInput, keyof ListingRangeState>,
): number | null => {
  if (stored.listingType !== "daily") return null;
  const kind = childKindOf({
    customisableDays: input.customisableDays ?? stored.customisableDays,
    listingType: input.listingType ?? stored.listingType,
  });
  if (kind !== "daily_fixed") return null;
  const days = input.durationDays ?? stored.durationDays;
  return stored.customisableDays || days !== stored.durationDays ? days : null;
};

/** One kind's span rules. Each rule reads only the columns it needs. A
 * standard listing has no calendar, so it declares no date rule: the
 * caller answers a non-daily listing without one. */
type SpanRule = {
  /** The day counts a child of this kind can serve, or null when it serves
   * any span. */
  readonly childSpans: (listing: DayPricedListing) => number[] | null;
  /** Whether the listing can start on `date` and hold `durationDays`. Only
   * a calendar-bearing kind declares one. */
  readonly childDateOk?: (
    listing: Listing,
    date: string,
    durationDays: number,
    holidays: Holiday[],
  ) => boolean;
  /** The day count a parent of this kind passes down: the buyer's choice when
   * the buyer picks the span, otherwise the listing's own. */
  readonly parentValue: <T>(
    listing: Pick<Listing, "durationDays">,
    whenCustomisable: T,
    whenStandard: T,
  ) => T;
};

/** The declared table. A kind missing here is a compile error, never a
 * fallthrough. Every rule that follows a listing's kind lives in one cell. */
export const SPAN_RULES: Readonly<Record<ChildKind, SpanRule>> = {
  daily_customisable: {
    // The caller has already asked the listing type. This cell judges the
    // calendar of a daily listing.
    childDateOk: (listing, date, durationDays, holidays) =>
      isBookingRangeValid(listing, date, durationDays, holidays),
    childSpans: (listing) => availableDayCounts(listing),
    parentValue: (_listing, whenCustomisable) => whenCustomisable,
  },
  daily_fixed: {
    childDateOk: (listing, date, _durationDays, holidays) =>
      getBookableStartDates(listing, holidays).includes(date),
    childSpans: (listing) => [clampDurationDays(listing.durationDays)],
    parentValue: <T>(listing: Pick<Listing, "durationDays">) =>
      clampDurationDays(listing.durationDays) as T,
  },
  standard: {
    childSpans: () => null,
    parentValue: (_listing, _whenCustomisable, whenStandard) => whenStandard,
  },
};
