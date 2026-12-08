import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  codeOf,
  depthOf,
  inTreeOrder,
  locationPathKey,
  parentPathOf,
  placeLocation,
} from "#shared/stock/hierarchy.ts";
import type { StockLocationStatus } from "#shared/stock/machines.ts";
import type { StockLocationKind } from "#shared/stock/primitives.ts";

/** What a write gets: the refusal, or the parent, the path, and the new path
 *  of each location below. */
type Outcome =
  | string
  | readonly [number | null, string, ...(readonly [number, string])[]];

/* jscpd:ignore-start -- static data, not code */
/** Two sites. WH1 holds a zone with a rack and a bin, and a second zone whose
 *  code starts with the code of the first. WH2 holds a zone with one bin. */
const TREE: readonly (readonly [
  number,
  StockLocationKind,
  number | null,
  string,
  StockLocationStatus?,
])[] = [
  [1, "site", null, "WH1"],
  [2, "zone", 1, "WH1/A"],
  [3, "rack", 2, "WH1/A/R1"],
  [4, "bin", 3, "WH1/A/R1/B1"],
  [5, "site", null, "WH2"],
  [6, "zone", 1, "WH1/AB", "full"],
  [7, "zone", 5, "WH2/Z"],
  [8, "bin", 7, "WH2/Z/B"],
  [9, "site", null, "OLD", "retired"],
];

/** Each write: what it shows, the stored id or null, the code, the kind, the
 *  typed parent path, and the outcome. */
const WRITES: readonly (readonly [
  string,
  number | null,
  string,
  StockLocationKind,
  string,
  Outcome,
])[] = [
  [
    "a new location with no parent sits at the top",
    null,
    " wh3 ",
    "site",
    "  ",
    [null, "WH3"],
  ],
  [
    "a new location sits inside the parent that the typed path names",
    null,
    "r2",
    "rack",
    " wh1/a ",
    [2, "WH1/A/R2"],
  ],
  [
    "a new location can leave levels out below its parent",
    null,
    "B9",
    "bin",
    "WH1",
    [1, "WH1/B9"],
  ],
  ["a blank code is refused", null, "  ", "site", "", "code_invalid"],
  ["a code with a slash is refused", null, "A/B", "site", "", "code_invalid"],
  [
    "a parent path that no location has is refused",
    null,
    "R2",
    "rack",
    "WH1/Q",
    "parent_missing",
  ],
  [
    "a parent of the same kind is refused",
    null,
    "Z",
    "zone",
    "WH1/A",
    "parent_rank",
  ],
  [
    "a parent of the same rank is refused",
    null,
    "V",
    "vehicle",
    "WH1/A",
    "parent_rank",
  ],
  [
    "a parent of a higher rank is refused",
    null,
    "S",
    "site",
    "WH1/A/R1",
    "parent_rank",
  ],
  ["a retired parent is refused", null, "Z", "zone", "OLD", "parent_closed"],
  [
    "a retired parent is refused before its rank",
    null,
    "S",
    "site",
    "OLD",
    "parent_closed",
  ],
  [
    "a full parent still takes a location",
    null,
    "R",
    "rack",
    "WH1/AB",
    [6, "WH1/AB/R"],
  ],
  [
    "a stored location that changes nothing moves nothing",
    2,
    "a",
    "zone",
    "wh1",
    [1, "WH1/A"],
  ],
  [
    "a new code moves the locations below, and no location beside",
    2,
    "North",
    "zone",
    "WH1",
    [1, "WH1/NORTH", [3, "WH1/NORTH/R1"], [4, "WH1/NORTH/R1/B1"]],
  ],
  [
    "a new parent moves the locations below",
    3,
    "R1",
    "rack",
    "WH2",
    [5, "WH2/R1", [4, "WH2/R1/B1"]],
  ],
  [
    "a location at the top can move below a parent",
    7,
    "Z",
    "zone",
    "WH1",
    [1, "WH1/Z", [8, "WH1/Z/B"]],
  ],
  [
    "a location is refused as its own parent",
    2,
    "A",
    "zone",
    "WH1/A",
    "parent_inside",
  ],
  [
    "a location inside the location is refused as its parent",
    2,
    "A",
    "zone",
    "WH1/A/R1",
    "parent_inside",
  ],
  [
    "a kind equal to a location directly inside is refused",
    2,
    "A",
    "rack",
    "WH1",
    "child_rank",
  ],
  [
    "a kind below a location directly inside is refused",
    2,
    "A",
    "shelf",
    "WH1",
    "child_rank",
  ],
  [
    "a kind above every location directly inside is accepted",
    2,
    "A",
    "aisle",
    "WH1",
    [1, "WH1/A"],
  ],
  [
    "the kinds of locations in other places do not count",
    7,
    "Z",
    "shelf",
    "WH2",
    [5, "WH2/Z"],
  ],
];

/** Each path with its key, the path above it, its code, and its depth. */
const PATHS: readonly (readonly [string, string, string, string, number])[] = [
  [" wh1 / a/r03 ", "WH1/A/R03", "WH1/A", "R03", 2],
  ["WH1", "WH1", "", "WH1", 0],
  ["", "", "", "", 0],
];

const UNORDERED = ["WH1-B", "WH1/A/R1", "WH2", "WH1", "WH1/A", "WH1 X"];
const ORDERED = ["WH1", "WH1/A", "WH1/A/R1", "WH1 X", "WH1-B", "WH2"];
/* jscpd:ignore-end */

const rows = TREE.map(([id, kind, parentId, path, status = "active"]) => ({
  id,
  kind,
  parentId,
  path,
  status,
}));

const outcomeOf = (
  id: number | null,
  code: string,
  kind: StockLocationKind,
  parentPath: string,
): Outcome => {
  const placed = placeLocation(rows, id, { code, kind, parentPath });
  if (!placed.ok) return placed.error;
  const { moved, parentId, path } = placed.value;
  return [
    parentId,
    path,
    ...moved.map((below) => [below.id, below.path] as const),
  ];
};

describe("the tree of stock locations", () => {
  for (const [what, id, code, kind, parentPath, outcome] of WRITES) {
    it(what, () => {
      expect(outcomeOf(id, code, kind, parentPath)).toEqual(outcome);
    });
  }

  it("reads the key, the path above, the code, and the depth of a path", () => {
    const read = PATHS.map(([typed]) => {
      const key = locationPathKey(typed);
      return [typed, key, parentPathOf(key), codeOf(key), depthOf(key)];
    });
    expect(read).toEqual(PATHS);
  });

  it("orders each location directly before the locations inside it", () => {
    const ordered = inTreeOrder(UNORDERED.map((path) => ({ path })));
    expect(ordered.map((row) => row.path)).toEqual(ORDERED);
  });
});
