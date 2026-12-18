// effects: pure
/**
 * Shared attribute contract and pure summary formatting for the live service
 * event hold preview rendered on the server and updated in the admin client.
 */

import { compact, mapNotNullish, partition } from "#fp";
import { bookedRangeLabel } from "#shared/booking-date-labels.ts";
import {
  keepIndividualDates,
  parseBookingDays,
  type SharedDates,
} from "#shared/booking-timing.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import { parseNonNegativeInt } from "#shared/validation/number.ts";

/* jscpd:ignore-start -- static data, not code */
export const HOLD_PREVIEW_ATTR = "data-hold-preview";
export const HOLD_DAILY_ATTR = "data-hold-daily";
export const HOLD_LISTING_ATTR = "data-hold-listing";
export const HOLD_RANGE_ATTR = "data-hold-range";
export const MIXED_START_ATTR = "data-mixed-start";
export const MIXED_DAYS_ATTR = "data-mixed-days";
/* jscpd:ignore-end */

export const SERVICE_DATE_ERRORS = {
  "invalid-date": "servicing.error.invalid_date",
  "missing-date": "servicing.error.daily_start_date",
} as const;

export const HOLD_PREVIEW_KEYS = [
  "daily",
  "days",
  "effect",
  "empty",
  "invalid-date",
  "invalid-days",
  "invalid-quantity",
  "missing-date",
  "standard",
  "start",
] as const;

type HoldPreviewKey = (typeof HOLD_PREVIEW_KEYS)[number];
export type HoldPreviewCopy = Readonly<Record<HoldPreviewKey, string>>;

export type HoldPreviewField = {
  readonly daily: boolean;
  readonly name: string;
  readonly rawQuantity: string;
  readonly savedRange?: string | null;
};

export type HoldPreviewDraft = {
  readonly badDateInput?: boolean;
  readonly daysValid: boolean;
  readonly daysValue: string;
  readonly fields: readonly HoldPreviewField[];
  readonly mixed?: SharedDates | null;
  readonly startDate: string;
};

/** Build the `data-*` attribute name for one preview copy key. */
export const holdPreviewDataAttr = (key: HoldPreviewKey): string =>
  `data-${key}`;

/** Build the `<output>` attribute map for every declared hold-preview copy key. */
export const holdPreviewDataset = (
  copy: HoldPreviewCopy,
): Record<string, string | boolean> =>
  Object.fromEntries([
    [HOLD_PREVIEW_ATTR, true],
    ...HOLD_PREVIEW_KEYS.map(
      (key) => [holdPreviewDataAttr(key), copy[key]] as const,
    ),
  ]);

type SelectedHold = {
  readonly daily: boolean;
  readonly name: string;
  readonly quantity: number | null;
  readonly savedRange: string | null;
};

const selectedHolds = mapNotNullish(
  (field: HoldPreviewField): SelectedHold | null => {
    const quantity = parseNonNegativeInt(field.rawQuantity);
    if (quantity === 0) return null;
    return {
      daily: field.daily,
      name: field.name,
      quantity,
      savedRange: field.savedRange ?? null,
    };
  },
);

const byDay = partition((hold: SelectedHold) => hold.daily);

const places = (
  label: string,
  rows: readonly SelectedHold[],
  individualRange?: string,
): string | null => {
  if (rows.length === 0) return null;
  const names = rows.map((row) => {
    const label = `${row.name} (${row.quantity})`;
    return individualRange
      ? `${label} · ${row.savedRange ?? individualRange}`
      : label;
  });
  return `${label}: ${names.join(", ")}.`;
};

/** An incomplete browser date has an empty value, even when the box is not empty. */
export const serviceDateProblem = (
  start: string,
  hasDaily: boolean,
  badInput = false,
): keyof typeof SERVICE_DATE_ERRORS | null => {
  if (badInput) return "invalid-date";
  if (start === "") return hasDaily ? "missing-date" : null;
  return isIsoDate(start) ? null : "invalid-date";
};

const previewDates = (
  { mixed, startDate }: HoldPreviewDraft,
  copy: HoldPreviewCopy,
  daily: boolean,
  dayCount: number,
) => {
  if (!startDate) return { label: null };
  const range = bookedRangeLabel(startDate, null, daily ? dayCount : 1);
  if (!daily) return { label: `${copy.start}: ${range}.` };
  if (mixed && keepIndividualDates(mixed, { dayCount, startDate })) {
    return { individualRange: range, label: null };
  }
  return { label: `${copy.days}: ${dayCount} (${range}).` };
};

/** Format the live hold summary for one draft service event state. */
export const formatHoldPreview = (
  draft: HoldPreviewDraft,
  copy: HoldPreviewCopy,
): string => {
  const holds = selectedHolds(draft.fields);
  if (holds.some((hold) => hold.quantity === null)) {
    return copy["invalid-quantity"];
  }
  const [daily, standard] = byDay(holds);
  const count = parseBookingDays(draft.daysValue);
  const issue = serviceDateProblem(
    draft.startDate,
    daily.length > 0,
    draft.badDateInput,
  );
  const invalidDays = count === null || !draft.daysValid;
  const dates =
    issue === null && !invalidDays
      ? previewDates(draft, copy, daily.length > 0, count)
      : null;
  const effect = holds.length === 0 ? copy.empty : copy.effect;
  return compact([
    places(copy.daily, daily, dates?.individualRange),
    issue === null ? null : copy[issue],
    invalidDays ? copy["invalid-days"] : null,
    dates?.label,
    places(copy.standard, standard),
    dates ? effect : null,
  ]).join(" ");
};
