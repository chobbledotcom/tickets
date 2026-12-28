// effects: pure
/**
 * Pure string and date replacement logic for bulk actions.
 *
 * Used by both the server (to apply replacements when duplicating listings)
 * and the client (to render a live preview of the same replacements).
 * Shared module must be browser-compatible: no runtime-specific imports.
 */

import { DAY_MS } from "#shared/time-constants.ts";
import { parseDateString } from "#shared/validation/date-string.ts";

/** The preview reads these keys. Only the server needs the message catalogue. */
/* jscpd:ignore-start -- static data, not code */
const NAME_FIELDS = {
  nameFind: {
    label: "group_actions.form_find_in_names",
    placeholder: "group_actions.form_find_placeholder",
    type: "text",
  },
  nameReplace: { label: "group_actions.form_replace_with", type: "text" },
} as const;

export const REPLACEMENT_FIELDS = {
  ...NAME_FIELDS,
  dateFind: { label: "group_actions.form_reference_date", type: "date" },
  dateReplace: { label: "group_actions.form_target_date", type: "date" },
} as const;
/* jscpd:ignore-end */

type DuplicateReplacements = Record<keyof typeof REPLACEMENT_FIELDS, string>;

/** Preview of what a single listing becomes after replacements are applied */
export interface DuplicatePreviewRow {
  id: number;
  /** An undated listing has no text. A shift outside the date range gives null. */
  newDate: string | null;
  newName: string;
  /** Original UTC ISO datetime, or empty string for listings with no date */
  originalDate: string;
  originalName: string;
}

/** Listing data needed to compute a preview row */
export interface PreviewableListing {
  date: string;
  id: number;
  name: string;
}

/**
 * Apply a literal find/replace substitution to a name.
 * Uses split/join so every occurrence is replaced without regex escaping.
 * An empty `find` returns the original name unchanged.
 */
export const applyNameReplacement = (
  name: string,
  find: string,
  replace: string,
): string => (find ? name.split(find).join(replace) : name);

/**
 * Compute the day offset between `find` and `replace` dates (replace - find).
 * Both must be YYYY-MM-DD strings from a `<input type="date">`. Empty or
 * malformed values return 0 (no shift).
 */
export const computeDayOffset = (find: string, replace: string): number => {
  const from = parseDateString(find);
  if (from === null) return 0;
  const to = parseDateString(replace);
  if (to === null) return 0;
  return (Date.parse(to) - Date.parse(from)) / DAY_MS;
};

/**
 * Shift a UTC ISO datetime by a number of days.
 * Empty input or zero offset returns the input unchanged.
 */
export const shiftUtcIsoByDays = (iso: string, days: number): string | null => {
  if (!iso || days === 0) return iso;
  const shifted = new Date(Date.parse(iso) + days * DAY_MS);
  const year = shifted.getUTCFullYear();
  return year >= 1 && year <= 9999 ? shifted.toISOString() : null;
};

/** Build preview rows for a list of listings using the shared replacement rules */
export const buildDuplicatePreview = (
  listings: readonly PreviewableListing[],
  r: DuplicateReplacements,
): DuplicatePreviewRow[] => {
  const offset = computeDayOffset(r.dateFind, r.dateReplace);
  return listings.map((e) => ({
    id: e.id,
    newDate: shiftUtcIsoByDays(e.date, offset),
    newName: applyNameReplacement(e.name, r.nameFind, r.nameReplace),
    originalDate: e.date,
    originalName: e.name,
  }));
};

/**
 * Format a UTC ISO datetime as "YYYY-MM-DD HH:MM" in the given timezone.
 * Browser-compatible (uses Intl via toLocaleString). Empty input → empty.
 * Mirrors the output of `formatDatetimeShortInTz` so server-rendered rows
 * and client-updated rows display identical strings.
 */
export const formatIsoForPreview = (iso: string | null, tz: string): string => {
  if (!iso) return "";
  const formatted = new Date(iso).toLocaleString("sv-SE", {
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
    month: "2-digit",
    timeZone: tz,
    year: "numeric",
  });
  return formatted.replace(/^(\d{4}-\d{2}-\d{2}) 24:/, "$1 00:");
};
