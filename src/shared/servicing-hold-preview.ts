// effects: pure
/**
 * Shared attribute contract and pure summary formatting for the live service
 * event hold preview rendered on the server and updated in the admin client.
 */

import { compact, mapNotNullish, once, partition } from "#fp";
import { DAY_MS } from "#shared/time-constants.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import {
  parseNonNegativeInt,
  parsePositiveInt,
} from "#shared/validation/number.ts";
import { MAX_DURATION_DAYS } from "#types";

export const HOLD_PREVIEW_ATTR = "data-hold-preview";
export const HOLD_TYPE_ATTR = "data-hold-type";
export const HOLD_LISTING_ATTR = "data-hold-listing";
export const HOLD_LISTING_TYPE_DAILY = "daily";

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
] as const;

type HoldPreviewKey = (typeof HOLD_PREVIEW_KEYS)[number];
export type HoldPreviewCopy = Readonly<Record<HoldPreviewKey, string>>;

export type HoldPreviewField = {
  readonly daily: boolean;
  readonly name: string;
  readonly rawQuantity: string;
};

export type HoldPreviewDraft = {
  readonly badDateInput?: boolean;
  readonly daysValid: boolean;
  readonly daysValue: string;
  readonly fields: readonly HoldPreviewField[];
  readonly startDate: string;
};

const HOLD_PREVIEW_LOCALE = "en-GB";

const calendar = once(
  () =>
    new Intl.DateTimeFormat(HOLD_PREVIEW_LOCALE, {
      dateStyle: "long",
      timeZone: "UTC",
    }),
);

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

/** Count calendar days in UTC so a clock change cannot move the last day. */
export const holdPreviewDateSpan = (start: string, days: number): string => {
  const first = Date.parse(`${start}T00:00:00Z`);
  const label = calendar().format(first);
  if (days === 1) return label;
  return `${label} – ${calendar().format(first + (days - 1) * DAY_MS)}`;
};

type SelectedHold = {
  readonly daily: boolean;
  readonly name: string;
  readonly quantity: number | null;
};

const selectedHolds = mapNotNullish(
  (field: HoldPreviewField): SelectedHold | null => {
    const quantity = parseNonNegativeInt(field.rawQuantity);
    if (quantity === 0) return null;
    return {
      daily: field.daily,
      name: field.name,
      quantity,
    };
  },
);

const byDay = partition((hold: SelectedHold) => hold.daily);

const places = (
  label: string,
  rows: readonly SelectedHold[],
): string | null => {
  if (rows.length === 0) return null;
  const names = rows.map((row) => `${row.name} (${row.quantity})`);
  return `${label}: ${names.join(", ")}.`;
};

/** An incomplete browser date has an empty value, even when the box is not empty. */
export const serviceDateProblem = (
  start: string,
  hasDaily: boolean,
  badInput = false,
): "invalid-date" | "missing-date" | null => {
  if (badInput) return "invalid-date";
  if (start === "") return hasDaily ? "missing-date" : null;
  return isIsoDate(start) ? null : "invalid-date";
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
  const count = parsePositiveInt(draft.daysValue || "1");
  const issue = serviceDateProblem(
    draft.startDate,
    daily.length > 0,
    draft.badDateInput,
  );
  const dateIssue = issue === null ? null : copy[issue];
  const invalidDays =
    count === null || count > MAX_DURATION_DAYS || !draft.daysValid;
  const valid = !dateIssue && !invalidDays;
  const range =
    valid && daily.length > 0
      ? `${copy.days}: ${count} (${holdPreviewDateSpan(draft.startDate, count)}).`
      : null;
  const effect = holds.length === 0 ? copy.empty : copy.effect;
  return compact([
    places(copy.daily, daily),
    dateIssue,
    invalidDays ? copy["invalid-days"] : null,
    range,
    places(copy.standard, standard),
    valid ? effect : null,
  ]).join(" ");
};
