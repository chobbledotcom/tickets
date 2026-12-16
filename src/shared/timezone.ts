// effects: pure
/**
 * Timezone conversion utilities built on the Temporal API.
 *
 * Temporal is imported from `temporal-polyfill` instead of a runtime global.
 * Bunny Edge can run on older Deno versions, and Deno only exposes `Temporal`
 * as a stable global from 2.7+. Bundling the polyfill keeps behaviour
 * identical across runtimes and tests instead of depending on a missing API.
 *
 * Provides simple string-in/string-out functions for the rest of the
 * codebase, with correct DST handling and explicit disambiguation.
 */

import { Temporal } from "temporal-polyfill";
import { lazyRef } from "#fp";
import { formatIsoForPreview } from "#shared/bulk-replace.ts";
import {
  notePublicPageChange,
  publicPageClock,
} from "#shared/public-page-deadline.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { succeeds } from "#shared/validation/succeeds.ts";

/** Pad a number to two digits */
const pad2 = (n: number): string => String(n).padStart(2, "0");

type LongDateFormatter = {
  formatter: Intl.DateTimeFormat;
  timezone: string;
};

const [getLongDateFormatter, setLongDateFormatter] =
  lazyRef<LongDateFormatter | null>(() => null);

const longDateFormatter = (timezone: string): Intl.DateTimeFormat => {
  const cached = getLongDateFormatter();
  if (cached?.timezone === timezone) return cached.formatter;
  const formatter = new Intl.DateTimeFormat("en-US", {
    month: "long",
    timeZone: timezone,
    timeZoneName: "short",
    weekday: "long",
  });
  setLongDateFormatter({ formatter, timezone });
  return formatter;
};

/** Convert epoch milliseconds to a ZonedDateTime in the given timezone */
const msToZoned = (ms: number, tz: string): Temporal.ZonedDateTime =>
  Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(tz);

/** Parse a UTC ISO string into a ZonedDateTime in the given timezone */
export const utcToZoned = (
  utcIso: string,
  tz: string,
): Temporal.ZonedDateTime => msToZoned(new Date(utcIso).getTime(), tz);

/**
 * Get today's date as YYYY-MM-DD in the given timezone.
 *
 * Reads the clock via `Date.now()` rather than `Temporal.Now` so the helper
 * stays controllable under `@std/testing/time`'s `FakeTime`, which patches
 * `Date`/timers but not `Temporal.Now`.
 */
export const todayInTz = (tz: string): string => {
  const clock = publicPageClock();
  if (clock?.localDay?.zone === tz) return clock.localDay.date;
  const day = msToZoned(clock?.at ?? Date.now(), tz).toPlainDate();
  const date = day.toString();
  if (clock) {
    const tomorrow = day.add({ days: 1 });
    notePublicPageChange(tomorrow.toZonedDateTime(tz).epochMilliseconds);
    // single-assignment-ignore: All daily windows share this request's date.
    clock.localDay = { date, zone: tz };
  }
  return date;
};

/** Today's calendar date as a branded `DateString` in the given timezone. */
export const todayDateInTz = (tz: string): DateString =>
  parseDateStringOrThrow(todayInTz(tz), "the configured timezone's clock");

/**
 * The epoch-ms instant of the START of a calendar day (00:00 local time) in
 * the given timezone. Turns a `YYYY-MM-DD` filter bound into an integer
 * `occurred_at` bound for ledger queries. Ranges follow the operator's
 * timezone rather than UTC.
 */
export const dayStartEpochMs = (date: string, tz: string): number =>
  new Date(localToUtc(`${date}T00:00:00`, tz)).getTime();

/** The `YYYY-MM-DD` calendar day an epoch-ms instant falls on in `tz`. The
 *  inverse direction of {@link dayStartEpochMs}, for labelling a stored
 *  `occurred_at` as the local day it belongs to. */
export const epochMsToTzDate = (ms: number, tz: string): string =>
  msToZoned(ms, tz).toPlainDate().toString();

/**
 * Strict datetime-local shape: a calendar date, optionally with a wall-clock
 * time. The app reads these values in the configured timezone. Reject UTC
 * `Z`, numeric offsets, and bracketed IANA zones here.
 * `Temporal.PlainDateTime.from` rejects `Z` but silently DISCARDS offsets
 * and zones, storing the wrong instant.
 *
 * The time fields carry ranges for the same reason: Temporal CLAMPS a `:60`
 * leap second to `:59` even under `overflow: "reject"`. Calendar validity stays
 * with Temporal.
 */
const NAIVE_DATETIME =
  /^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?)?$/;

/**
 * Parse a naive datetime-local value into a PlainDateTime. Rejects inputs
 * with an offset or zone up front, then delegates calendar checks to
 * Temporal. `overflow: "reject"` catches impossible dates like 2026-02-30
 * instead of clamping them.
 */
const parseNaiveDateTime = (value: string): Temporal.PlainDateTime => {
  if (!NAIVE_DATETIME.test(value)) {
    throw new RangeError(`Non-naive datetime: ${value}`);
  }
  return Temporal.PlainDateTime.from(value, { overflow: "reject" });
};

/**
 * Convert a naive datetime-local value (YYYY-MM-DDTHH:MM) to a UTC ISO string,
 * interpreting the value as local time in the given timezone.
 *
 * Uses 'compatible' disambiguation: spring-forward gaps resolve to the later
 * (post-transition) time. Fall-back overlaps resolve to the earlier time.
 */
export const localToUtc = (naive: string, tz: string): string => {
  try {
    return parseNaiveDateTime(naive)
      .toZonedDateTime(tz, { disambiguation: "compatible" })
      .toInstant()
      .toString({ fractionalSecondDigits: 3 });
  } catch {
    throw new Error(`Invalid datetime: ${naive}`);
  }
};

/**
 * Format a UTC ISO datetime string for display in the given timezone.
 * Returns a string such as "Monday 15 June 2026 at 14:00 BST".
 */
export const formatDatetimeInTz = (utcIso: string, tz: string): string => {
  const { year, day, hour, minute } = utcToZoned(utcIso, tz);

  // Use Intl for weekday/month names and timezone abbreviation
  const parts = longDateFormatter(tz).formatToParts(new Date(utcIso));

  const get = (type: string): string =>
    requireValue(
      parts.find((p) => p.type === type),
      `Missing formatted date part ${type}`,
    ).value;

  return `${get("weekday")} ${day} ${get("month")} ${year} at ${pad2(hour)}:${pad2(
    minute,
  )} ${get("timeZoneName")}`;
};

/**
 * Compact format for table cells: "yyyy-MM-dd HH:mm" in the given timezone.
 * Delegates to the browser-compatible `formatIsoForPreview` helper so the
 * same formatting runs on the server and in the admin JS bundle.
 */
export const formatDatetimeShortInTz = (utcIso: string, tz: string): string =>
  formatIsoForPreview(utcIso, tz);

/**
 * Convert a UTC ISO datetime string to a datetime-local input value
 * (YYYY-MM-DDTHH:MM) in the given timezone.
 * Used for pre-populating form inputs with timezone-adjusted values.
 */
export const utcToLocalInput = (utcIso: string, tz: string): string => {
  const z = utcToZoned(utcIso, tz);
  return `${z.year}-${pad2(z.month)}-${pad2(z.day)}T${pad2(z.hour)}:${pad2(
    z.minute,
  )}`;
};

/**
 * Check if a naive datetime-local string is a parseable datetime.
 * Does not interpret timezone — purely a format check.
 */
export const isValidDatetime = (value: string): boolean =>
  succeeds(() => parseNaiveDateTime(value));
