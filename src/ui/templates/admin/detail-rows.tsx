// effects: pure
/**
 * Shared detail table rows for admin pages (listing, group, calendar)
 */

import { map, sumByKey, sumOf } from "#fp";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { formatCurrency } from "#shared/currency/index.ts";
import { flatText } from "#shared/flat-text.ts";
import type { AttendeeQuestionData } from "#templates/attendee-table/types.ts";
import {
  CapacityMeter,
  capacityLevel,
  capacityMeterText,
} from "#templates/components/capacity.tsx";
import { type Attendee, hasTicketQuantity } from "#types";

/** A key/value row for the listing-details-table */
export type DetailRow = {
  key: string;
  value: Child;
};

// ---------------------------------------------------------------------------
// Attendee stats helpers
// ---------------------------------------------------------------------------

/** Group totals need no personal fields from the booking. */
export type CheckInLine = Pick<Attendee, "checked_in" | "quantity">;

/** Sum the quantity field across a list of attendees */
export const sumQuantity = sumOf((a: CheckInLine) => a.quantity);

/** How many people the doors admitted: the sum of every line's count. */
export const countCheckedIn = sumOf((a: CheckInLine) => a.checked_in);

/** Count attendee rows that are fully checked in. Partial bookings do not
 * count until every ticket on the row is admitted. */
export const countCheckedInRows = (attendees: CheckInLine[]): number =>
  attendees.filter((a) => a.checked_in === a.quantity).length;

/** Calculate total revenue in cents from attendees */
export const calculateTotalRevenue = sumOf((a: Attendee) =>
  Number.parseInt(a.price_paid, 10),
);

// ---------------------------------------------------------------------------
// Checked-in stats
// ---------------------------------------------------------------------------

/** Computed checked-in statistics for an attendee list. Exported so SQL
 *  callers like the Overview tab can pass {@link buildStatDetailRows} the
 *  same shape {@link getCheckedInStats} builds. */
export type CheckedInStats = {
  ticketsCheckedIn: number;
  ticketsTotal: number;
  rowsCheckedIn: number;
  rowsTotal: number;
  hasMultiQuantity: boolean;
};

/** Compute checked-in stats from an attendee list. Only real (quantity > 0)
 * lines count, because a no-quantity sentinel row is not a ticket. Sentinel
 * rows must not inflate counts or force a false multi-quantity split, though
 * they still show in the unfiltered admin roster. */
export const getCheckedInStats = (
  allAttendees: CheckInLine[],
): CheckedInStats => {
  const attendees = allAttendees.filter(hasTicketQuantity);
  const ticketsTotal = sumQuantity(attendees);
  return {
    hasMultiQuantity: ticketsTotal !== attendees.length,
    rowsCheckedIn: countCheckedInRows(attendees),
    rowsTotal: attendees.length,
    ticketsCheckedIn: countCheckedIn(attendees),
    ticketsTotal,
  };
};

/** A progress DetailRow: `${t(labelKey)}${suffix}` keyed to "done / total …". */
const progressRow = (
  labelKey: string,
  suffix: string,
  done: number,
  total: number,
): DetailRow => ({
  key: `${t(labelKey)}${suffix}`,
  value: capacityMeterText(done, total),
});

/** Build the checked-in detail row(s) — splits into two when multi-quantity */
export const buildCheckedInRows = (
  stats: CheckedInStats,
  suffix: string,
): DetailRow[] =>
  stats.hasMultiQuantity
    ? [
        progressRow(
          "detail_rows.tickets_checked_in",
          suffix,
          stats.rowsCheckedIn,
          stats.rowsTotal,
        ),
        progressRow(
          "detail_rows.attendees_checked_in",
          suffix,
          stats.ticketsCheckedIn,
          stats.ticketsTotal,
        ),
      ]
    : [
        progressRow(
          "common.checked_in",
          suffix,
          stats.ticketsCheckedIn,
          stats.ticketsTotal,
        ),
      ];

// ---------------------------------------------------------------------------
// Question answer summary
// ---------------------------------------------------------------------------

/** A question's answer option */
type QuestionAnswer = { id: number; text: string };

const answerCount = (counts: Map<number, number>, id: number): number => {
  const count = counts.get(id);
  return count === undefined ? 0 : count;
};

/** Count how many times each answer was selected across all attendees */
const countAnswers = (answerMap: Map<number, number[]>): Map<number, number> =>
  sumByKey(
    (id: number) => id,
    () => 1,
  )([...answerMap.values()].flat());

/** Format answers as "text (count), text (count), ..." */
const formatAnswerSummary = (
  answers: QuestionAnswer[],
  counts: Map<number, number>,
): string =>
  map((a: QuestionAnswer) => `${a.text} (${answerCount(counts, a.id)})`)(
    answers,
  ).join(", ");

/** Build answer count summary as DetailRows */
export const buildAnswerSummaryRows = (
  questionData: AttendeeQuestionData | undefined,
): DetailRow[] => {
  if (!questionData || questionData.questions.length === 0) return [];
  const counts = countAnswers(questionData.attendeeAnswerMap);
  return map(
    (q: { text: string; answers: QuestionAnswer[] }): DetailRow => ({
      key: flatText(q.text),
      value: formatAnswerSummary(q.answers, counts),
    }),
  )(questionData.questions);
};

// ---------------------------------------------------------------------------
// Shared detail rows builder
// ---------------------------------------------------------------------------

/** Input for shared detail rows on group, listing, and calendar pages. */
export type SharedDetailInput = {
  attendees: Attendee[];
  attendeeCount: number;
  maxCapacity: number;
  /** Calculate attendee revenue when no authoritative total is supplied. */
  hasPaidListing: boolean;
  questionData?: AttendeeQuestionData | undefined;
  labelSuffix?: string;
  /** Authoritative total revenue (minor units) independent of loaded attendee
   * rows. The group page passes ledger-projected income so deleted bookings
   * still count. Summing attendee rows silently drops revenue from deleted
   * bookings. */
  revenue?: number;
};

/** Build a single attendee-count detail row, with danger styling near capacity */
const buildAttendeeRow = (
  count: number,
  maxCapacity: number,
  suffix: string,
): DetailRow => ({
  key: `${t("terms.attendees")}${suffix}`,
  value:
    maxCapacity > 0
      ? CapacityMeter({
          count,
          danger: capacityLevel(count, maxCapacity).nearLimit,
          max: maxCapacity,
        })
      : String(count),
});

/** Build a revenue detail row from a minor-units total */
const buildRevenueRow = (revenue: number): DetailRow => ({
  key: t("detail_rows.total_revenue"),
  value: formatCurrency(revenue),
});

/** The stat rows shared by the attendee-derived and SQL-derived detail tables:
 *  check-in progress, an optional revenue total, and the answer summary. The
 *  attendee-count row is prepended separately by {@link buildSharedDetailRows},
 *  since a stat-only caller renders its own count. */
export type StatDetailInput = {
  checkedInStats: CheckedInStats;
  /** Received revenue in minor units. Omit this row when no total applies. */
  revenue?: number | undefined;
  questionData?: AttendeeQuestionData | undefined;
  labelSuffix: string;
};

/** Build the check-in / revenue / answer-summary rows from precomputed stats.
 *  Shared so the Overview tab (SQL aggregates) and the roster/group/calendar
 *  pages (in-memory attendee lists) render byte-identical rows. */
export const buildStatDetailRows = ({
  checkedInStats,
  revenue,
  questionData,
  labelSuffix,
}: StatDetailInput): DetailRow[] => [
  ...buildCheckedInRows(checkedInStats, labelSuffix),
  ...(revenue !== undefined ? [buildRevenueRow(revenue)] : []),
  ...buildAnswerSummaryRows(questionData),
];

/** Build the shared detail rows: attendees, checked-in, revenue, question summary */
export const buildSharedDetailRows = ({
  attendees,
  attendeeCount,
  maxCapacity,
  hasPaidListing,
  questionData,
  labelSuffix = "",
  revenue,
}: SharedDetailInput): DetailRow[] => [
  buildAttendeeRow(attendeeCount, maxCapacity, labelSuffix),
  ...buildStatDetailRows({
    checkedInStats: getCheckedInStats(attendees),
    labelSuffix,
    questionData,
    revenue:
      revenue ??
      (hasPaidListing ? calculateTotalRevenue(attendees) : undefined),
  }),
];
