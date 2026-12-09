// effects: pure
/**
 * The booking lines an API update leaves the attendee with. The body names the
 * complete set, as the admin Edit tab does. A line that matches a stored row
 * keeps that row's identity, so the edit changes the row in place. Any other
 * line is a new row. A stored row that no line names is removed. Pure
 * data-in/data-out.
 */

import type { DesiredListingLine } from "#db/attendee-types.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { mapNotNullish } from "#fp";
import { firstOf, requireValue } from "#shared/required-value.ts";
import type { ApiLine } from "./api-attendees-parse.ts";

/** Key matching a line and stored row on the same listing and day. */
const lineSlotKey = (line: ApiLine): string => {
  const { startAt } = dateToStartEnd(line.date, line.durationDays);
  return `${line.listing.id}:${startAt}`;
};

const existingSlotKey = (row: ExistingLine): string =>
  `${row.booking.listing_id}:${row.booking.start_at}`;

/** One desired line: the matched row's identity, or a new row. */
const desiredLine = (
  line: ApiLine,
  row: ExistingLine | undefined,
): DesiredListingLine => ({
  date: line.date,
  durationDays: line.durationDays,
  exists: row !== undefined,
  key: row?.key ?? "",
  listingId: line.listing.id,
  packageGroupId: row?.booking.package_group_id ?? 0,
  parentListingId: row?.booking.parent_listing_id ?? 0,
  quantity: line.quantity,
});

const unmatchedByListing = <T>(
  items: readonly T[],
  matched: { has: (item: T) => boolean },
  listingIdOf: (item: T) => number,
): Map<number, T[]> =>
  Map.groupBy(
    items.filter((item) => !matched.has(item)),
    (item) => listingIdOf(item),
  );

/** Pairs each line with the stored row it changes. A line first claims the
 *  row on its own listing and day. A line that moved day claims a row of the
 *  same listing when it is the only line and the only free row for it. */
const pairLines = (
  lines: ApiLine[],
  existing: ExistingLine[],
): Map<ApiLine, ExistingLine> => {
  const existingBySlot = Map.groupBy(existing, (row) => existingSlotKey(row));
  const exactPairs: [ApiLine, ExistingLine][] = [
    ...Map.groupBy(lines, (line) => lineSlotKey(line)),
  ].flatMap(([key, slotLines]) => {
    const slotRows = existingBySlot.get(key) ?? [];
    return slotLines
      .slice(0, slotRows.length)
      .map((line, index): [ApiLine, ExistingLine] => [
        line,
        requireValue(slotRows[index], "Expected paired row in slot bucket"),
      ]);
  });
  const exactMap = new Map(exactPairs);
  const exactClaimed = new Set(exactMap.values());
  const movedByListing = unmatchedByListing(
    lines,
    exactMap,
    (line) => line.listing.id,
  );
  const freeByListing = unmatchedByListing(
    existing,
    exactClaimed,
    (row) => row.booking.listing_id,
  );
  const movedPairs = mapNotNullish(
    ([listingId, moved]: [number, ApiLine[]]):
      | [ApiLine, ExistingLine]
      | null => {
      const rows = freeByListing.get(listingId);
      if (moved.length !== 1 || rows?.length !== 1) return null;
      return [
        firstOf(moved, "Expected moved line")[0],
        firstOf(rows, "Expected free row")[0],
      ];
    },
  )(movedByListing);
  return new Map([...exactPairs, ...movedPairs]);
};

/** The lines of an update that names `lines`, in the order it names them. */
export const namedLines = (
  lines: ApiLine[],
  existing: ExistingLine[],
): DesiredListingLine[] => {
  const paired = pairLines(lines, existing);
  return lines.map((line) => desiredLine(line, paired.get(line)));
};
