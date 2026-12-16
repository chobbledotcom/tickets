// effects: pure
/**
 * One walk that collapses buyer-facing rows behind their package. Rows booked
 * through a collapsing package gather into one group at the first row's spot.
 * Every other row stands alone. Display labels stay with the caller — only
 * the grouping is shared.
 */

import { groupToMap, mapNotNullish } from "#fp";
import { seenBefore } from "#shared/seen-before.ts";

/** One row group: a collapsed package's rows carry its group id. A row that
 * stands alone carries none. */
export type PackageRowGroup<Row> = {
  groupId?: number | undefined;
  rows: Row[];
};

/** Walk rows once, gathering every package the caller allows to collapse into
 * one group at its first row's position. The one place the row→package walk
 * lives, so every buyer-facing surface (emails, SVG tickets, the public pay
 * page) groups rows identically. */
export const groupPackageRows = <Row>(
  rows: readonly Row[],
  groupIdOf: (row: Row) => number,
  collapses: (groupId: number) => boolean,
): PackageRowGroup<Row>[] => {
  const collapsedByGroup = groupToMap(
    groupIdOf,
    (row: Row) => row,
  )(rows.filter((row) => collapses(groupIdOf(row))));
  const emitted = seenBefore<number>();
  return mapNotNullish((row: Row): PackageRowGroup<Row> | null => {
    const groupId = groupIdOf(row);
    const groupRows = collapsedByGroup.get(groupId);
    if (groupRows === undefined) return { rows: [row] };
    return emitted(groupId) ? null : { groupId, rows: groupRows };
  })(rows);
};

/** Walk one order's rows, gathering each package that a row carries. The pay
 *  page and the invoice both group an order the same way, so a standalone row
 *  and an unknown package stay single rows. */
export const orderPackageRows = <Row extends { packageGroupId: number }>(
  rows: readonly Row[],
): PackageRowGroup<Row>[] =>
  groupPackageRows(
    rows,
    (row) => row.packageGroupId,
    (groupId) => groupId !== 0,
  );
