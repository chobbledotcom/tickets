// effects: pure
/** The tree of stock locations. Each location keeps its whole path, such as
 *  `WH1/A/R03`. The path of a location starts with the path of the location
 *  that it sits inside. This module holds the rules of the tree and no IO. */

import { requiredMapValue } from "#fp";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  STOCK_LOCATION_EMPTY_STATUSES,
  type StockLocationStatus,
} from "#shared/stock/machines.ts";
import {
  STOCK_LOCATION_RANK,
  type StockLocationKind,
  stockKeyText,
} from "#shared/stock/primitives.ts";
import { childrenByIds, subtreeIds } from "#shared/tree.ts";

/** The facts of one stored location that the tree rules read. */
export type TreeLocation = {
  readonly id: number;
  readonly kind: StockLocationKind;
  readonly parentId: number | null;
  readonly path: string;
  readonly status: StockLocationStatus;
};

/** Where a write wants a location to sit. `parentPath` is blank for a
 *  location at the top of the tree. */
export type WantedPlace = {
  readonly code: string;
  readonly kind: StockLocationKind;
  readonly parentPath: string;
};

/** Why the tree refuses a place. */
export type PlacementError =
  | "child_rank"
  | "code_invalid"
  | "parent_closed"
  | "parent_inside"
  | "parent_missing"
  | "parent_rank";

/** The place a write gets: the location it sits inside, its path, and the new
 *  path of each location below it. */
export type Placement = {
  readonly moved: readonly { readonly id: number; readonly path: string }[];
  readonly parentId: number | null;
  readonly path: string;
};

const SEPARATOR = "/";

/** A change to a parent can change the full path without a new bin ID. */
export const destinationChanged = (
  expectedId: number,
  expectedPath: string | undefined,
  currentId: number,
  currentPath: string,
): boolean =>
  expectedId !== currentId ||
  (expectedPath !== undefined && expectedPath !== currentPath);

/** A typed path as the tree keeps it. */
export const locationPathKey = (text: string): string =>
  text.split(SEPARATOR).map(stockKeyText).join(SEPARATOR);

/** The path of the location that this path sits inside. Blank at the top. */
export const parentPathOf = (path: string): string =>
  path.slice(0, Math.max(path.lastIndexOf(SEPARATOR), 0));

/** The code of a location: the last part of its path. */
export const codeOf = (path: string): string =>
  path.slice(path.lastIndexOf(SEPARATOR) + 1);

/** How many locations a path sits inside. */
export const depthOf = (path: string): number =>
  path.split(SEPARATOR).length - 1;

/** Whether `path` sits inside the location at `ancestor`. */
const isInside = (path: string, ancestor: string): boolean =>
  path.startsWith(`${ancestor}${SEPARATOR}`);

/** The locations in tree order: each one directly before the locations
 *  inside it. */
export const inTreeOrder = <Row extends { readonly path: string }>(
  rows: readonly Row[],
): Row[] => {
  // The lowest character stands for the separator, so a location sorts
  // before every code that only starts with its own. Each path is unique.
  const byKey = new Map(
    rows.map((row) => [row.path.replaceAll(SEPARATOR, "\u0000"), row]),
  );
  return [...byKey.keys()]
    .toSorted()
    .map((key) => requiredMapValue(byKey, key));
};

/** The location that a write names as its parent: null at the top, or the
 *  refusal when no location has the path. */
const parentOf = (
  rows: readonly TreeLocation[],
  parentPath: string,
): Result<TreeLocation | null, PlacementError> => {
  const key = locationPathKey(parentPath);
  if (key === "") return okResult(null);
  const parent = rows.find((row) => row.path === key);
  return parent === undefined
    ? errorResult("parent_missing")
    : okResult(parent);
};

/** Why `self` cannot sit inside `parent` as `kind`, or null when it can. */
const parentRefusalOrNull = (
  parent: TreeLocation,
  self: TreeLocation | undefined,
  kind: StockLocationKind,
): PlacementError | null => {
  if (
    self !== undefined &&
    (parent.id === self.id || isInside(parent.path, self.path))
  ) {
    return "parent_inside";
  }
  if (STOCK_LOCATION_EMPTY_STATUSES.includes(parent.status))
    return "parent_closed";
  return STOCK_LOCATION_RANK[parent.kind] < STOCK_LOCATION_RANK[kind]
    ? null
    : "parent_rank";
};

/** Whether a location directly inside `id` has a rank that `kind` does not
 *  sit above. */
const breaksRankBelow = (
  rows: readonly TreeLocation[],
  id: number,
  kind: StockLocationKind,
): boolean =>
  rows.some(
    (row) =>
      row.parentId === id &&
      STOCK_LOCATION_RANK[row.kind] <= STOCK_LOCATION_RANK[kind],
  );

/** The new path of each location below a location that moves from one path
 *  to another. A location that keeps its path moves nothing. */
const movedBelow = (
  rows: readonly TreeLocation[],
  from: string,
  to: string,
): Placement["moved"] =>
  from === to
    ? []
    : rows
        .filter((row) => isInside(row.path, from))
        .map((row) => ({
          id: row.id,
          path: `${to}${row.path.slice(from.length)}`,
        }));

/** The place of a new location (`id` null) or of a stored one. The tree
 *  refuses a code that holds the separator and a parent that does not exist.
 *  It refuses a parent that is the location, sits inside it, or takes no
 *  more locations. It refuses a kind that breaks the rank order above or
 *  below. */
export const placeLocation = (
  rows: readonly TreeLocation[],
  id: number | null,
  wanted: WantedPlace,
): Result<Placement, PlacementError> => {
  const code = stockKeyText(wanted.code);
  if (code === "" || code.includes(SEPARATOR)) {
    return errorResult("code_invalid");
  }
  const parent = parentOf(rows, wanted.parentPath);
  if (!parent.ok) return parent;
  const self = rows.find((row) => row.id === id);
  const refusal =
    parent.value === null
      ? null
      : parentRefusalOrNull(parent.value, self, wanted.kind);
  if (refusal !== null) return errorResult(refusal);
  if (self !== undefined && breaksRankBelow(rows, self.id, wanted.kind)) {
    return errorResult("child_rank");
  }
  const path =
    parent.value === null ? code : `${parent.value.path}${SEPARATOR}${code}`;
  return okResult({
    moved: self === undefined ? [] : movedBelow(rows, self.path, path),
    parentId: parent.value === null ? null : parent.value.id,
    path,
  });
};

/** A reader of every location id at or below `rootId` (including `rootId`).
 *  It answers an empty set when no location holds `rootId`. It reads the tree
 *  one time, so a caller can ask for many roots. Uses cycle-safe BFS over
 *  `parentId`. */
export const locationSubtreeIds = (
  locations: readonly Pick<TreeLocation, "id" | "parentId">[],
): ((rootId: number) => ReadonlySet<number>) => {
  const childrenByParent = childrenByIds(
    locations,
    (location) => location.parentId,
    (location) => location.id,
  );
  const known = new Set(locations.map((location) => location.id));
  return (rootId) =>
    known.has(rootId)
      ? new Set([rootId, ...subtreeIds(childrenByParent, rootId)])
      : new Set();
};
