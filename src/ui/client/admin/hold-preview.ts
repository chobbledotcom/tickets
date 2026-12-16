// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { compact, mapNotNullish, once, partition } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { isRealCalendarDay } from "#shared/validation/date-string.ts";
import {
  parseNonNegativeInt,
  parsePositiveInt,
} from "#shared/validation/number.ts";
import {
  forEachMatch,
  onFormEdit,
  requiredAttribute,
  requiredChild,
} from "#src/ui/client/dom.ts";

const calendar = once(
  () =>
    new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }),
);

/** Count calendar days in UTC so a clock change cannot move the last day. */
const dateSpan = (start: string, days: number): string => {
  const first = Date.parse(`${start}T00:00:00Z`);
  const label = calendar().format(first);
  if (days === 1) return label;
  return `${label} – ${calendar().format(first + (days - 1) * DAY_MS)}`;
};

type Hold = { daily: boolean; name: string; quantity: number | null };

const selectedHolds = mapNotNullish((field: HTMLInputElement): Hold | null => {
  const quantity = parseNonNegativeInt(field.value);
  if (quantity === 0) return null;
  return {
    daily: field.dataset.holdType === "daily",
    name: requiredAttribute(field, "data-hold-listing"),
    quantity,
  };
});

const byDay = partition((hold: Hold) => hold.daily);

const places = (label: string, rows: Hold[]) => {
  if (rows.length === 0) return null;
  const names = rows.map((row) => `${row.name} (${row.quantity})`);
  return `${label}: ${names.join(", ")}.`;
};

type PreviewText = (key: string) => string;

const dateProblem = (start: string, daily: boolean, text: PreviewText) => {
  if (start === "") return daily ? text("missing-date") : null;
  return isRealCalendarDay(start) ? null : text("invalid-date");
};

const holdSummary = (
  fields: NodeListOf<HTMLInputElement>,
  start: string,
  days: HTMLInputElement,
  text: PreviewText,
): string => {
  const holds = selectedHolds(fields);
  if (holds.some((hold) => hold.quantity === null)) {
    return text("invalid-quantity");
  }
  const [daily, standard] = byDay(holds);
  const count = parsePositiveInt(days.value || "1");
  const dateIssue = dateProblem(start, daily.length > 0, text);
  const invalidDays = count === null || !days.validity.valid;
  const valid = !dateIssue && !invalidDays;
  const range =
    valid && daily.length > 0
      ? `${text("days")}: ${count} (${dateSpan(start, count)}).`
      : null;
  const effect = holds.length === 0 ? "empty" : "effect";
  return compact([
    places(text("daily"), daily),
    dateIssue,
    invalidDays ? text("invalid-days") : null,
    range,
    places(text("standard"), standard),
    valid ? text(effect) : null,
  ]).join(" ");
};

const setupPreview = (output: HTMLOutputElement): void => {
  const form = requireValue(output.closest("form"), "Service event form");
  const start = requiredChild<HTMLInputElement>(form, '[name="startDate"]');
  const days = requiredChild<HTMLInputElement>(form, '[name="dayCount"]');
  const fields = form.querySelectorAll<HTMLInputElement>("[data-hold-type]");
  const text = (key: string) => requiredAttribute(output, `data-${key}`);

  const update = () => {
    const next = holdSummary(fields, start.value, days, text);
    if (output.textContent === next) return;
    // single-assignment-ignore: Announce the current draft once.
    output.textContent = next;
  };
  update();
  onFormEdit(form, update);
};

export const initHoldPreview = (): void =>
  forEachMatch("[data-hold-preview]", setupPreview);
