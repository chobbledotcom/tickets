// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Progressive enhancement for the attendee form's shared date controls.
 *
 * The form works without JavaScript — the start date and day-count select are
 * plain fields. This script improves the date-first flow:
 *   - Hides the day-count select until a start date is chosen.
 *   - Updates option labels with the end date as start date changes, matching
 *     the server's `formatDateLabel`.
 *   - Shows the "save dates for accurate availability" notice again whenever
 *     the start date or length changes.
 */

// Mirrors the server's `formatDateLabel` ("Sunday 15 March 2026") without
// duplicating name tables. English parts come from Intl and reassemble in
// the same order.
const PARTS_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
  weekday: "long",
  year: "numeric",
});

/** End-date label for an `n`-day booking starting on `iso` (UTC), matching the
 * server's `formatDateLabel(addDays(start, n - 1))`. */
const endDateLabel = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (n - 1));
  const parts = new Map(
    PARTS_FORMAT.formatToParts(d).map((p) => [p.type, p.value]),
  );
  return `${parts.get("weekday")} ${parts.get("day")} ${parts.get("month")} ${parts.get("year")}`;
};

export const initAttendeeDates = (): void => {
  const start = document.querySelector<HTMLInputElement>(
    'input[name="startDate"]',
  );
  if (!start) return;
  const dayCount = document.querySelector<HTMLSelectElement>(
    'select[name="dayCount"]',
  );
  const dayCountLabel = document.querySelector<HTMLElement>(
    "[data-day-count-label]",
  );
  const notice = document.querySelector<HTMLElement>(
    "[data-availability-notice]",
  );

  const updateLabels = (): void => {
    if (!dayCount || !start.value) return;
    for (const opt of Array.from(dayCount.options)) {
      const n = Number(opt.value);
      opt.textContent = `${n} day${n === 1 ? "" : "s"}: ${endDateLabel(start.value, n)}`;
    }
  };

  // Reveal the end-date select only once a start date is present.
  const syncGate = (): void => {
    if (dayCountLabel) dayCountLabel.hidden = !start.value;
  };

  const reshowNotice = (): void => {
    if (notice) notice.hidden = false;
  };

  syncGate();
  updateLabels();
  start.addEventListener("input", () => {
    syncGate();
    updateLabels();
    reshowNotice();
  });
  dayCount?.addEventListener("change", reshowNotice);
};
