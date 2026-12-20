/**
 * Stock locations over the admin JSON API: add, list, read, change, move,
 * and delete, with the rules of the location tree.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import {
  addLocation,
  answersOf,
  changeLocation,
  inTurn,
  listed,
  listedPaths,
  moveLocation,
  NO_REVISION,
  openWarehouse,
  PATH,
  type RefusalKey,
  raced,
  refusal,
  refusalOf,
  removeLocation,
  savedRow,
  type Wanted,
  warehouseWith,
} from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import { emptyResultSet } from "#test-utils/db-helpers/result-set.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { withVirtualBackoff } from "#test-utils/virtual-time.ts";

/* jscpd:ignore-start -- static data, not code */
/** A site, a zone in it, a rack in the zone, and a second site with a zone
 *  of the same code. */
const TREE: readonly Wanted[] = [
  ["site", "WH1"],
  ["zone", "A", "WH1"],
  ["rack", "R1", "WH1/A"],
  ["site", "WH2"],
  ["zone", "A", "WH2"],
];
const TREE_PATHS = ["WH1", "WH1/A", "WH1/A/R1", "WH2", "WH2/A"];

/** An add that a tree rule refuses: the body, and the rule. */
const REFUSED_ADDS: readonly (readonly [Wanted, RefusalKey])[] = [
  [["zone", "a", "WH1"], "path_taken"],
  [["site", "WH2"], "path_taken"],
  [["site", "S", "WH1"], "parent_rank"],
  [["zone", "Z", "WH1/A"], "parent_rank"],
  [["bin", "B", "WH1/Q"], "parent_missing"],
  [["bin", "B/1", "WH1"], "code_invalid"],
];

/** A body that the API refuses before the tree reads it. */
const BAD_ADDS: readonly (readonly [Record<string, unknown>, string])[] = [
  [{ code: undefined }, "code is required"],
  [{ name: undefined }, "name is required"],
  [{ code: "  " }, "code is required"],
  [{ kind: "room" }, "kind has an invalid value"],
  [{ max_weight_g: -1 }, "max_weight_g has an invalid value"],
  [{ max_weight_g: 1.5 }, "max_weight_g has an invalid value"],
  [{ max_weight_g: 1_000_000_001 }, "max_weight_g has an invalid value"],
  [{ inner_length_mm: 100_001 }, "inner_length_mm has an invalid value"],
  [{ code: "A".repeat(33) }, "Code must be 32 characters or fewer"],
];

/** A change of the zone WH1/A, and each path with its revision afterwards. */
const ZONE_MOVES: readonly (readonly [
  string,
  Record<string, unknown>,
  readonly (readonly [string, number])[],
])[] = [
  [
    "a new code changes the path of every location below",
    { code: "north" },
    [
      ["WH1", 1],
      ["WH1/NORTH", 2],
      ["WH1/NORTH/R1", 1],
      ["WH2", 1],
      ["WH2/A", 1],
    ],
  ],
  [
    "a new parent moves the location with every location below",
    { code: "B", parent_path: "wh2" },
    [
      ["WH1", 1],
      ["WH2", 1],
      ["WH2/A", 1],
      ["WH2/B", 2],
      ["WH2/B/R1", 1],
    ],
  ],
];

/** A change that a tree rule refuses: the place of the location in TREE,
 *  the body, and the rule. */
const REFUSED_MOVES: readonly (readonly [
  number,
  Record<string, unknown>,
  RefusalKey,
])[] = [
  [1, { parent_path: "WH1/A" }, "parent_inside"],
  [1, { parent_path: "WH1/A/R1" }, "parent_inside"],
  [1, { kind: "rack" }, "child_rank"],
  [2, { kind: "zone" }, "parent_rank"],
  [2, { parent_path: "WH3" }, "parent_missing"],
  [1, { parent_path: "WH2" }, "path_taken"],
  [0, { code: "WH2" }, "path_taken"],
];

const STALE =
  "This location changed after you opened it. Open it again, then make your changes.";

/** A change that the API refuses whatever the tree holds. */
const BAD_CHANGES: readonly (readonly [
  Record<string, unknown>,
  number,
  string,
])[] = [
  [{ code: "  ", revision: 1 }, 422, "code cannot be empty"],
  [{ name: "", revision: 1 }, 422, "name cannot be empty"],
  [{ name: "Three", revision: 0 }, 422, NO_REVISION],
  [{ name: "Three", revision: 1.5 }, 422, NO_REVISION],
  [{ name: "Three" }, 409, STALE],
  [{ name: "Three", revision: 2 }, 409, STALE],
];

/** Locations in the order of their adds, and the order that the list gives. */
const MIXED: readonly Wanted[] = [
  ["site", "WH2"],
  ["site", "WH1"],
  ["zone", "B", "WH1"],
  ["site", "WH1-X"],
  ["zone", "A", "WH1"],
  ["bin", "B1", "WH1/A"],
];
const MIXED_LISTED = ["WH1", "WH1/A", "WH1/A/B1", "WH1/B", "WH1-X", "WH2"];
/* jscpd:ignore-end */

const emptyDim = (max: number | null) => ({
  max,
  measured_items: 0,
  overloaded: false,
  percent: max === null ? null : 0,
  remaining: max,
  unmeasured_items: 0,
  used: 0,
});

const emptyCapacity = (
  maxWeightG: number | null = null,
  maxVolumeCm3: number | null = null,
) => ({
  footprint_cm2: {
    measured_items: 0,
    packed_inside: 0,
    total: 0,
    unmeasured_items: 0,
  },
  item_count: 0,
  total_quantity: 0,
  volume_cm3: { ...emptyDim(maxVolumeCm3), packed_inside: 0 },
  weight_g: emptyDim(maxWeightG),
});

describeWithEnv("stock locations over the admin API", { db: true }, () => {
  describe("add", () => {
    it("answers 201 with the location as saved, its code in capitals", async () => {
      const { api } = await openWarehouse();
      const site = await addLocation(api, ["site", " wh1 "]);
      const limits = {
        inner_height_mm: 300,
        inner_length_mm: 100,
        inner_width_mm: 200,
        max_volume_cm3: null,
        max_weight_g: 5000,
      };
      const words = { name: "Small parts", notes: "By the door" };
      const bin = await addLocation(api, ["bin", "b1", "wh1"], {
        ...limits,
        ...words,
      });
      expect([site, bin]).toEqual([
        {
          ...Object.fromEntries(Object.keys(limits).map((key) => [key, null])),
          attribute_option_ids: [],
          capacity: emptyCapacity(),
          code: "WH1",
          id: site.id,
          kind: "site",
          name: "wh1",
          notes: "",
          parent_id: null,
          parent_path: "",
          path: "WH1",
          revision: 1,
          scan_token: site.scan_token,
          status: "active",
        },
        {
          ...limits,
          ...words,
          attribute_option_ids: [],
          capacity: emptyCapacity(5000, 6000),
          code: "B1",
          id: bin.id,
          kind: "bin",
          parent_id: site.id,
          parent_path: "WH1",
          path: "WH1/B1",
          revision: 1,
          scan_token: bin.scan_token,
          status: "active",
        },
      ]);
      expect(savedRow(await api.get(`${PATH}/${bin.id}`))).toEqual(bin);
    });

    it("answers the status and the message of each tree rule, and adds nothing", async () => {
      const { api } = await warehouseWith(TREE);
      const answers = await answersOf(
        REFUSED_ADDS,
        ([[kind, code, parent_path]]) =>
          api.post(PATH, { code, kind, name: "New", parent_path }),
      );
      expect(answers).toEqual(REFUSED_ADDS.map(([, key]) => refusal(key)));
      expect((await listed(api)).map((row) => row.path)).toEqual(TREE_PATHS);
    });

    it("answers 422 for a field that is missing or out of range", async () => {
      const { api } = await openWarehouse();
      const answers = await answersOf(BAD_ADDS, ([body]) =>
        api.post(PATH, { code: "A", kind: "site", name: "A", ...body }),
      );
      expect(answers).toEqual(BAD_ADDS.map(([, message]) => [422, message]));
      expect(await listed(api)).toEqual([]);
    });

    it("of two adds of one code in one place sent together, exactly one is saved", async () => {
      const { api } = await warehouseWith([["site", "WH1"]]);
      const answers = await raced(
        ["A", "a"].map((code) =>
          api.post(PATH, {
            code,
            kind: "zone",
            name: code,
            parent_path: "WH1",
          }),
        ),
      );
      expect(answers).toEqual([[201, null], refusal("path_taken")]);
      expect((await listed(api)).map((row) => row.path)).toEqual([
        "WH1",
        "WH1/A",
      ]);
    });
  });

  describe("list", () => {
    it("answers each location directly before the locations inside it", async () => {
      const { api } = await warehouseWith(MIXED);
      expect((await listed(api)).map((row) => row.path)).toEqual(MIXED_LISTED);
    });
  });

  describe("change", () => {
    it("writes the fields that the body names, and adds one to the revision", async () => {
      const { api, rows } = await warehouseWith([["bin", "B1"]]);
      const [bin] = rows;
      const changes = { max_weight_g: 70, name: "Loose parts", notes: "Bolts" };
      const saved = savedRow(
        await changeLocation(api, bin!.id, { ...changes, revision: 1 }),
      );
      expect(saved).toEqual({
        ...bin,
        ...changes,
        capacity: emptyCapacity(70),
        revision: 2,
      });
      const cleared = await changeLocation(api, bin!.id, {
        max_weight_g: null,
        revision: 2,
      });
      expect(await listed(api)).toEqual([
        {
          ...saved,
          capacity: emptyCapacity(),
          max_weight_g: null,
          revision: 3,
        },
      ]);
      expect(cleared.status).toBe(200);
    });

    it("reports a bad revision for a location that the replica lacks", async () => {
      const { api } = await openWarehouse();
      const bin = await addLocation(api, ["bin", "B1"]);
      using _replica = aroundDbRead(
        (sql) => sql.startsWith("SELECT") && sql.includes("stock_locations"),
        async () => emptyResultSet(),
      );
      expect(await api.statusOf("GET", `${PATH}/${bin.id}`)).toBe(404);
      const bad = await changeLocation(api, bin.id, { revision: 0 });
      expect(refusalOf(bad)).toEqual([422, NO_REVISION]);
    });

    it("refuses a blank field, a body with no revision, and an old or a later revision", async () => {
      const { api, rows } = await warehouseWith([["bin", "B1"]]);
      const answers = await answersOf(BAD_CHANGES, ([body]) =>
        changeLocation(api, rows[0]!.id, body),
      );
      expect(answers).toEqual(
        BAD_CHANGES.map(([, status, message]) => [status, message]),
      );
      expect(await listedPaths(api)).toEqual([["B1", 1]]);
    });

    it("of two changes that read one revision and are sent together, exactly one is saved", async () => {
      const { api, rows } = await warehouseWith([["bin", "B1"]]);
      const answers = await raced(
        ["One", "Two"].map((name) =>
          changeLocation(api, rows[0]!.id, { name, revision: 1 }),
        ),
      );
      expect(answers).toEqual([[200, null], refusal("stale")]);
      expect(await listedPaths(api)).toEqual([["B1", 2]]);
    });

    it("does not save the change if its activity write stays busy", async () => {
      const { api, rows } = await warehouseWith([["bin", "B1"]]);
      const bin = rows[0]!;
      const body = { name: "Loose parts", revision: bin.revision };
      const status = await withDbFault(
        sql`CREATE TRIGGER fail_stock_activity BEFORE INSERT ON activity_log
            BEGIN SELECT RAISE(ABORT, 'SQLITE_BUSY on stock activity'); END`,
        "fail_stock_activity",
        () =>
          withVirtualBackoff(() =>
            api.statusOf("PUT", `${PATH}/${bin.id}`, body),
          ),
      );
      expect(status).toBe(503);
      expect(await listed(api)).toEqual([bin]);
      const saved = savedRow(await changeLocation(api, bin.id, body));
      expect(saved).toEqual({ ...bin, name: body.name, revision: 2 });
    });

    for (const [what, body, paths] of ZONE_MOVES) {
      it(what, async () => {
        const { api, rows } = await warehouseWith(TREE);
        const zone = rows[1]!;
        const saved = savedRow(
          await changeLocation(api, zone.id, { ...body, revision: 1 }),
        );
        expect(await listedPaths(api)).toEqual(paths);
        expect((await listed(api)).filter((row) => row.id === zone.id)).toEqual(
          [saved],
        );
      });
    }

    it("a moved location names its new parent", async () => {
      const { api, rows } = await warehouseWith(TREE);
      const [, zone, rack, other] = rows;
      await changeLocation(api, zone!.id, {
        code: "B",
        parent_path: "WH2",
        revision: 1,
      });
      const byId = new Map((await listed(api)).map((row) => [row.id, row]));
      expect([
        byId.get(zone!.id)?.parent_id,
        byId.get(rack!.id)?.parent_id,
        byId.get(rack!.id)?.parent_path,
      ]).toEqual([other!.id, zone!.id, "WH2/B"]);
    });

    it("refuses a move that breaks a tree rule, and moves nothing", async () => {
      const { api, rows } = await warehouseWith(TREE);
      const answers = await answersOf(REFUSED_MOVES, ([at, body]) =>
        changeLocation(api, rows[at]!.id, { ...body, revision: 1 }),
      );
      expect(answers).toEqual(REFUSED_MOVES.map(([, , key]) => refusal(key)));
      expect(await listedPaths(api)).toEqual(
        TREE_PATHS.map((path) => [path, 1]),
      );
    });

    it("of two locations that move to one place together, exactly one moves", async () => {
      const { api, rows } = await warehouseWith(TREE);
      const answers = await raced(
        [rows[1]!, rows[4]!].map((zone) =>
          changeLocation(api, zone.id, {
            code: "N",
            parent_path: "",
            revision: 1,
          }),
        ),
      );
      expect(answers).toEqual([[200, null], refusal("path_taken")]);
      expect(
        (await listedPaths(api)).filter(([path]) => path === "N"),
      ).toHaveLength(1);
    });

    it("answers 404 for a location that does not exist", async () => {
      const { api } = await openWarehouse();
      expect([
        (await api.get(`${PATH}/9`)).status,
        (await changeLocation(api, 9, { name: "X", revision: 1 })).status,
        (await removeLocation(api, 9, "X")).status,
      ]).toEqual([404, 404, 404]);
    });
  });

  describe("delete", () => {
    it("deletes a location only when the confirmation names it, and frees its code", async () => {
      const { api } = await openWarehouse();
      const bin = await addLocation(api, ["bin", "B1"], { name: "Loose" });
      await moveLocation(api, bin.id, "retire", bin.revision);
      const statuses = await inTurn(["B1", "Loose", "Loose"], async (name) => [
        (await removeLocation(api, bin.id, name)).status,
        (await listed(api)).length,
      ]);
      expect(statuses).toEqual([
        [422, 1],
        [200, 0],
        [404, 0],
      ]);
      expect((await addLocation(api, ["bin", "b1"])).path).toBe("B1");
    });

    it("keeps a location that is not retired", async () => {
      const { api, rows } = await warehouseWith([["bin", "B1"]]);
      const answer = await removeLocation(api, rows[0]!.id, "B1");
      expect(refusalOf(answer)).toEqual(refusal("not_retired"));
      expect(await listedPaths(api)).toEqual([["B1", 1]]);
    });
  });
});
