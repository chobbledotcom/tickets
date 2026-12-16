/**
 * The refusal diagnosis: which line of a refused order first tipped it over
 * capacity. The guarded write cannot say which statement it aborted on. The
 * order is asked again as prefix searches on the primary: pure probe plans in
 * this module's helpers, with one batch ask via `queryBatchPrimary`.
 * (src/shared/db/attendees/capacity/checks.ts keeps the write-time capacity
 * predicates and the shared demand buckets.)
 */

import type { ResultSet } from "@libsql/client";
import type { LineBooking } from "#db/attendee-types.ts";
import {
  addDemandToBucket,
  buildCartCapacitySql,
  type CartDemand,
  getOrCreateBucket,
} from "#db/capacity-batch.ts";
import { queryBatchPrimary, resultRows } from "#db/client.ts";
import { records } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import {
  groupToMap,
  iterateUntilAsync,
  requiredMapValue,
  sortedNumbers,
  unique,
} from "#fp";
import { unfold } from "#shared/fp-cells.ts";
import { MAX_FORM_LINES } from "#shared/limits.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import type { ListingCapacityRow } from "./types.ts";

type LineListingFacts = {
  groupIds: number[];
  listingType: ListingCapacityRow["listingType"];
};

/** One cart demand for a slice of lines, each line counted on its own date. */
const linesDemand = (
  lines: LineBooking[],
  factsById: Map<number, LineListingFacts>,
): CartDemand => {
  const demand: CartDemand = {
    groupDemand: new Map(),
    listingDemand: new Map(),
  };
  for (const line of lines) {
    const facts = requiredMapValue(factsById, line.listingId);
    const item = {
      durationDays: line.durationDays,
      listingId: line.listingId,
      quantity: line.quantity,
    };
    addDemandToBucket(
      getOrCreateBucket(demand.listingDemand, line.listingId),
      facts,
      item,
      line.date,
    );
    for (const groupId of facts.groupIds) {
      addDemandToBucket(
        getOrCreateBucket(demand.groupDemand, groupId),
        facts,
        item,
        line.date,
      );
    }
  }
  return demand;
};

/** Prefixes one probe batch samples. Eight keeps a whole typical order's
 * diagnosis inside one snapshot batch. A longer order narrows its bracket by
 * this factor per batch so statements per request stay bounded. One statement
 * per prefix grows the request with the square of order length. The
 * whole-order probe rides every batch, so a room freed between batches still
 * names no listing. */
const PROBE_STRIDE = 8;

/** Probing batches one diagnosis can spend. This gives the longest allowed
 * order enough batches to narrow its bracket to the tipping line, with
 * headroom for mid-search bookings to reset the search. Past this bound, a
 * room that moves under every batch names nothing instead of spending more
 * probes. This keeps one request's database calls bounded for any order size. */
const MAX_PROBE_BATCHES =
  Math.ceil(Math.log(MAX_FORM_LINES) / Math.log(PROBE_STRIDE)) + 4;

/** The prefixes one batch asks: evenly by stride from the fitting end of
 * the bracket, plus the bracket ends and the whole order. */
const batchProbePrefixes = (
  longestFit: number,
  shortestUnfit: number,
  orderLength: number,
): number[] => {
  const step = Math.ceil((shortestUnfit - longestFit) / PROBE_STRIDE);
  const sampled = unfold(longestFit + step, (prefix) =>
    prefix < shortestUnfit ? { next: prefix + step, value: prefix } : null,
  );
  // Ascending, so the bracket walk below finds the first unfit prefix in
  // numeric order rather than insertion order.
  return sortedNumbers([
    ...sampled,
    ...(longestFit > 0 ? [longestFit] : []),
    shortestUnfit,
    orderLength,
  ]);
};

/** The two facts SELECTs one batch re-reads: the order's listing rows and
 * their group memberships. The pre-search batch and every probe batch share
 * them. */
const buildFactsStatements = (
  listingIds: readonly number[],
): [SqlStatement, SqlStatement] => [
  records.listings.byId(listingIds).pick("id", "listingType"),
  from(tables.group_listings)
    .where({ listingId: listingIds })
    .pick("listingId", "groupId"),
];

/** Fold two facts result sets into the model that probes build demands from.
 * Reports an order listing missing from the snapshot, whether its row is gone
 * or a membership row outlives it. */
const readFacts = (
  listingIds: readonly number[],
  listingResult: ResultSet,
  memberResult: ResultSet,
): { facts: Map<number, LineListingFacts>; vanished: boolean } => {
  const groupsByListing = groupToMap(
    (row: { groupId: number; listingId: number }) => row.listingId,
    (row) => row.groupId,
  )(resultRows<{ groupId: number; listingId: number }>(memberResult));
  const facts = new Map<number, LineListingFacts>(
    resultRows<Pick<ListingCapacityRow, "id" | "listingType">>(
      listingResult,
    ).map((row) => [
      row.id,
      {
        groupIds: groupsByListing.get(row.id) ?? [],
        listingType: row.listingType,
      },
    ]),
  );
  const vanished = listingIds.some((id) => !facts.has(id));
  return { facts, vanished };
};

/** Whether the facts used to build a probe batch's demands changed at its own
 * snapshot. Returns false only when every order listing's type and sorted
 * group ids match, member by member. The two models come from different
 * snapshots, which can return memberships in different row orders. Each
 * listing's group ids sort before comparison. Listing ids stay in bind order,
 * so cross-listing order never affects the compare. */
const listingFactsChanged = (
  listingIds: readonly number[],
  withDemand: Map<number, LineListingFacts>,
  atSnapshot: Map<number, LineListingFacts>,
): boolean =>
  listingIds.some((id) => {
    const groupsThatMattered = (facts: LineListingFacts): string =>
      facts.listingType +
      JSON.stringify(facts.groupIds.toSorted((left, right) => left - right));
    return (
      groupsThatMattered(requiredMapValue(withDemand, id)) !==
      groupsThatMattered(requiredMapValue(atSnapshot, id))
    );
  });

/** One batch's verdict: the fits, the facts for the next batch, and whether
 * facts moved or a listing vanished. Any change voids the fits. */
type ProbeBatch = {
  factsById: Map<number, LineListingFacts>;
  fits: Map<number, boolean> | null;
  vanished: boolean;
};

/** Ask one batch of prefixes through one primary snapshot. The batch also
 * re-reads the order's listing facts beside its probes. Fits count only when
 * the facts behind the demands still hold at the batch's snapshot. A
 * membership or type change only voids the batch and never steers its answer. */
const askWhetherPrefixesFit = async (
  lines: LineBooking[],
  factsById: Map<number, LineListingFacts>,
  probes: readonly number[],
  listingIds: readonly number[],
): Promise<ProbeBatch> => {
  const results = await queryBatchPrimary([
    ...probes.map((prefix) =>
      buildCartCapacitySql(linesDemand(lines.slice(0, prefix), factsById)),
    ),
    ...buildFactsStatements(listingIds),
  ]);
  const fresh = readFacts(
    listingIds,
    requireValue(
      results[probes.length],
      "Probe batch missing listing facts result",
    ),
    requireValue(
      results[probes.length + 1],
      "Probe batch missing group membership result",
    ),
  );
  const fits =
    fresh.vanished || listingFactsChanged(listingIds, factsById, fresh.facts)
      ? null
      : new Map(
          probes.map((prefix, index) => {
            const result = requireValue(
              results[index],
              "Probe batch missing prefix result",
            );
            const [row] = firstOf(
              resultRows<{ fits: number }>(result),
              "Prefix capacity probe returned no row",
            );
            return [prefix, row.fits === 1];
          }),
        );
  return {
    factsById: fresh.vanished ? factsById : fresh.facts,
    fits,
    vanished: fresh.vanished,
  };
};

/** The index of the first line that does not fit, found by stride batches
 * over order prefixes. A typical order finishes in one snapshot batch, while
 * a longer one narrows its bracket by the stride factor per batch. Every batch
 * probes its carried bracket ends. If freed room makes the whole order fit
 * again, it names nothing. If consumed room outruns the fitting bound, that
 * bound fails and resets the bracket to the start. A line is named only when
 * one batch proves an adjacent prefix pair — fitting below, unfit above. Null
 * means nothing is proven at a snapshot, and no line is named. */
const firstUnfitLineIndex = (
  lines: LineBooking[],
  initialFacts: Map<number, LineListingFacts>,
  listingIds: readonly number[],
): Promise<number | null> =>
  iterateUntilAsync(
    {
      batch: 0,
      factsById: initialFacts,
      longestFit: 0,
      shortestUnfit: lines.length,
    },
    async ({ batch, factsById, longestFit, shortestUnfit }) => {
      // The budget ran out with no adjacent probed pair. The room kept changing
      // between snapshots, so no line is proven the culprit. An unproven guess
      // can name a line that fits right now.
      if (batch >= MAX_PROBE_BATCHES) return { done: true, value: null };
      const probes = batchProbePrefixes(
        longestFit,
        shortestUnfit,
        lines.length,
      );
      const asked = await askWhetherPrefixesFit(
        lines,
        factsById,
        probes,
        listingIds,
      );
      // An order listing vanished: the refusal cause cannot be proven on a
      // listing that no longer exists, so no line is named.
      if (asked.vanished) return { done: true, value: null };
      if (asked.fits === null) {
        // The facts moved under this batch — a membership or type change.
        // The batch proves nothing. The next one re-metres on the fresh facts.
        return {
          done: false,
          next: {
            batch: batch + 1,
            factsById: asked.factsById,
            longestFit,
            shortestUnfit,
          },
        };
      }
      const fits = asked.fits;
      // The whole order fitting again at this snapshot means the room was
      // freed again and no line is named.
      if (fits.get(lines.length)) return { done: true, value: null };
      // When above zero, the smallest probe is the carried fitting bound. A
      // booking that outran it makes it the first unfit prefix. The bracket
      // then falls back to (0, bound] so the next batch re-metres from the
      // start.
      const firstUnfit = requireValue(
        probes.find((prefix) => !fits.get(prefix)),
        "Unfit order probe batch had no unfit prefix",
      );
      const fittingBefore = probes[probes.indexOf(firstUnfit) - 1] ?? 0;
      if (firstUnfit - fittingBefore <= 1) {
        return { done: true, value: firstUnfit - 1 };
      }
      return {
        done: false,
        next: {
          batch: batch + 1,
          factsById,
          longestFit: fittingBefore,
          shortestUnfit: firstUnfit,
        },
      };
    },
  );

/** The listing whose line first tipped a guarded write over capacity — the
 * statement the write aborted on, named by prefix searches over the refused
 * order. A shared group limit counts, whatever dates the lines sit on.
 *
 * The reads run on the primary because the refused write did. A replica can
 * lag behind the booking that took the last place, and the isolate's caches
 * can hold a listing another isolate deleted. */
export const refusedOrderUnfitListingIds = async (
  lines: LineBooking[],
): Promise<number[]> => {
  if (lines.length === 0) return [];
  const listingIds = unique(lines.map((line) => line.listingId));
  const [listingResult, memberResult] = await queryBatchPrimary(
    buildFactsStatements(listingIds),
  );
  const { facts: factsById, vanished } = readFacts(
    listingIds,
    listingResult,
    memberResult,
  );
  // A vanished listing cannot carry the refusal cause, and a request that
  // names a listing without facts must not guess at its demand.
  if (vanished) return [];

  const firstUnfit = await firstUnfitLineIndex(lines, factsById, listingIds);
  if (firstUnfit === null) return [];
  return [
    requireValue(lines[firstUnfit], "Refusal diagnosis index out of bounds")
      .listingId,
  ];
};
