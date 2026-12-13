import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import type {
  StockKitLink,
  StockMeasureItem,
} from "#shared/stock/calculators.ts";
import {
  ancestorIds,
  computeAuditDiff,
  findMoveOverload,
  IdempotencyKeySchema,
  type MovableAccessoryCandidate,
  type OverloadCheckLocation,
  planAccessoryMoves,
  STOCK_SCAN_MODES,
  STOCK_SCANNER_WORD_TABLE,
  STOCK_SCANNER_WORDS,
  StockScanModeSchema,
  StockScannerWordsSchema,
  stockScannerWording,
} from "#shared/stock/scanner.ts";

const makeLoc = (
  id: number,
  overrides: Partial<OverloadCheckLocation> = {},
): OverloadCheckLocation => ({
  id,
  innerHeightMm: null,
  innerLengthMm: null,
  innerWidthMm: null,
  maxVolumeCm3: null,
  maxWeightG: null,
  parentId: null,
  path: `L${id}`,
  ...overrides,
});

const makeItem = (
  id: number,
  locationId: number,
  overrides: Partial<StockMeasureItem> = {},
): StockMeasureItem => ({
  heightMm: null,
  id,
  lengthMm: null,
  locationId,
  name: `Item ${id}`,
  quantity: 1,
  sku: `ITM-${id}`,
  status: "available",
  trackingMode: "unit",
  weightG: null,
  widthMm: null,
  ...overrides,
});

const makeCandidate = (
  id: number,
  locationId: number,
  overrides: Partial<MovableAccessoryCandidate> = {},
): MovableAccessoryCandidate => ({
  id,
  locationId,
  name: `Acc ${id}`,
  sku: `ACC-${id}`,
  status: "available",
  ...overrides,
});

describe("shared > stock > scanner", () => {
  it("validates idempotency keys and scan modes strictly", () => {
    const nonString = v.safeParse(IdempotencyKeySchema, 123);
    expect(nonString.success).toBe(false);
    expect(nonString.issues?.[0]?.message).toBe("idempotency_key must be text");

    const tooShort = v.safeParse(IdempotencyKeySchema, "1234567");
    expect(tooShort.success).toBe(false);
    expect(tooShort.issues?.[0]?.message).toBe(
      "idempotency_key must be 8 to 64 URL-safe characters",
    );

    expect(v.safeParse(IdempotencyKeySchema, "12345678").success).toBe(true);
    expect(v.safeParse(IdempotencyKeySchema, "a".repeat(64)).success).toBe(
      true,
    );
    expect(v.safeParse(IdempotencyKeySchema, "a".repeat(65)).success).toBe(
      false,
    );
    expect(v.safeParse(IdempotencyKeySchema, "bad key!").success).toBe(false);
    expect(v.safeParse(IdempotencyKeySchema, "ok_Key-09").success).toBe(true);

    expect(STOCK_SCAN_MODES).toEqual(["inspect", "putaway", "status", "audit"]);
    for (const mode of STOCK_SCAN_MODES) {
      expect(v.safeParse(StockScanModeSchema, mode).success).toBe(true);
    }
    expect(v.safeParse(StockScanModeSchema, "other").success).toBe(false);
  });

  it("walks ancestorIds safely including missing ids and cycles", () => {
    const locations = [
      makeLoc(1, { parentId: null, path: "Z1" }),
      makeLoc(2, { parentId: 1, path: "Z1/S1" }),
      makeLoc(3, { parentId: 2, path: "Z1/S1/B1" }),
    ];
    expect(ancestorIds(locations, 3)).toEqual([3, 2, 1]);
    expect(ancestorIds(locations, 999)).toEqual([]);

    const cyclic = [
      makeLoc(10, { parentId: 11 }),
      makeLoc(11, { parentId: 10 }),
    ];
    expect(ancestorIds(cyclic, 10)).toEqual([10, 11]);
  });

  it("detects new weight or volume overloads without false-triggering sibling moves under an overloaded zone", () => {
    const locations: OverloadCheckLocation[] = [
      makeLoc(1, { maxWeightG: 500, parentId: null, path: "Z1" }),
      makeLoc(2, { maxWeightG: 400, parentId: 1, path: "Z1/B1" }),
      makeLoc(3, {
        maxVolumeCm3: 100,
        maxWeightG: 400,
        parentId: 1,
        path: "Z1/B2",
      }),
      makeLoc(4, { maxWeightG: null, parentId: null, path: "Z2" }),
    ];
    const items: StockMeasureItem[] = [
      makeItem(10, 2, { weightG: 300 }),
      makeItem(11, 3, { weightG: 300 }),
      makeItem(12, 4, {
        heightMm: 100,
        lengthMm: 100,
        weightG: 50,
        widthMm: 100,
      }),
      makeItem(13, 4, { weightG: 200 }),
    ];

    // Moving item 13 (200g) from Z2 to Z1/B1 (300g, max 400g) overloads Z1/B1 first.
    const weightRes = findMoveOverload(locations, items, [], [13], 2);
    expect(weightRes.overload).toEqual({
      locationId: 2,
      locationPath: "Z1/B1",
      maxVolumeCm3: null,
      maxWeightG: 400,
      projectedVolumeCm3: 0,
      projectedWeightG: 500,
    });

    // Moving item 12 (1000 cm3, 50g) from Z2 to Z1/B2 (max 100 cm3) overloads volume on Z1/B2.
    const volRes = findMoveOverload(locations, items, [], [12], 3);
    expect(volRes.overload).toEqual({
      locationId: 3,
      locationPath: "Z1/B2",
      maxVolumeCm3: 100,
      maxWeightG: 400,
      projectedVolumeCm3: 1000,
      projectedWeightG: 350,
    });

    // Z1 is already overloaded (300+300=600 > 500), so moving a 50g item from Z1/B1 -> Z1/B2
    // does NOT increase Z1's weight and keeps Z1/B2 at 350 <= 400 => no new overload!
    const siblingItems = [
      makeItem(10, 2, { weightG: 300 }),
      makeItem(11, 3, { weightG: 300 }),
      makeItem(14, 2, { weightG: 50 }),
    ];
    const siblingRes = findMoveOverload(locations, siblingItems, [], [14], 3);
    expect(siblingRes.overload).toBeNull();
    expect(siblingRes.after.get(3)?.weightG.used).toBe(350);

    // Moving packed-inside accessory along with parent does not double-count packed volume.
    const packedParent = makeItem(20, 4, {
      heightMm: 50,
      lengthMm: 50,
      weightG: 10,
      widthMm: 40, // 100 cm3
    });
    const packedChild = makeItem(21, 4, {
      heightMm: 50,
      lengthMm: 50,
      weightG: 10,
      widthMm: 40, // 100 cm3, packed inside parent
    });
    const packedLinks: StockKitLink[] = [
      {
        accessoryItemId: 21,
        packedInsideParent: true,
        parentItemId: 20,
        quantityRequired: 1,
        requiredInKit: true,
      },
    ];
    const packedRes = findMoveOverload(
      locations,
      [packedParent, packedChild],
      packedLinks,
      [20, 21],
      3,
    );
    expect(packedRes.overload).toBeNull();
    expect(packedRes.after.get(3)?.volumeCm3.used).toBe(100);
  });

  it("partitions reachable kit accessories across movable and all four skip reasons, deduplicating diamond DAGs", () => {
    const itemsById = new Map<number, MovableAccessoryCandidate>([
      [2, makeCandidate(2, 10, { status: "available" })],
      [3, makeCandidate(3, 20, { status: "available" })],
      [4, makeCandidate(4, 30, { status: "available" })],
      [5, makeCandidate(5, 10, { status: "checked_out" })],
      [6, makeCandidate(6, 10, { status: "available" })],
      [7, makeCandidate(7, 10, { status: "maintenance" })],
    ]);
    // Diamond DAG: 1 -> 2 -> 6 and 1 -> 6, plus 1 -> 3, 4, 5, 7, and dangling id 999.
    const links = [
      { accessoryItemId: 2, parentItemId: 1 },
      { accessoryItemId: 6, parentItemId: 2 },
      { accessoryItemId: 6, parentItemId: 1 },
      { accessoryItemId: 3, parentItemId: 1 },
      { accessoryItemId: 4, parentItemId: 1 },
      { accessoryItemId: 5, parentItemId: 1 },
      { accessoryItemId: 7, parentItemId: 1 },
      { accessoryItemId: 999, parentItemId: 1 },
    ];

    const baseSkipped = [
      { id: 3, name: "Acc 3", reason: "already_there", sku: "ACC-3" },
      { id: 4, name: "Acc 4", reason: "different_location", sku: "ACC-4" },
      { id: 5, name: "Acc 5", reason: "not_movable", sku: "ACC-5" },
    ] as const;
    const plan = planAccessoryMoves(
      1,
      10,
      { id: 20, status: "active" },
      itemsById,
      links,
    );
    expect(plan.toMove.map((item) => item.id)).toEqual([2, 6, 7]);
    expect(plan.skipped).toEqual(baseSkipped);

    // Quarantine destination rejects non-damaged/non-repair accessories as location_closed.
    const quarantinePlan = planAccessoryMoves(
      1,
      10,
      { id: 20, status: "quarantine" },
      itemsById,
      links,
    );
    expect(quarantinePlan.toMove.map((item) => item.id)).toEqual([7]);
    expect(quarantinePlan.skipped).toEqual([
      { id: 2, name: "Acc 2", reason: "location_closed", sku: "ACC-2" },
      ...baseSkipped,
      { id: 6, name: "Acc 6", reason: "location_closed", sku: "ACC-6" },
    ]);
  });

  it("computes bin audit diffs cleanly with deduplicated scans", () => {
    const expected = [
      { id: 1, sku: "A1" },
      { id: 2, sku: "A2" },
    ];
    const scanned = [
      { id: 1, sku: "A1" },
      { id: 3, sku: "X1" },
      { id: 1, sku: "A1-UPDATED" },
    ];
    const diff = computeAuditDiff(expected, scanned);
    expect(diff.matched).toEqual([{ id: 1, sku: "A1-UPDATED" }]);
    expect(diff.unexpected).toEqual([{ id: 3, sku: "X1" }]);
    expect(diff.missing).toEqual([{ id: 2, sku: "A2" }]);
  });

  it("builds typed scanner wording from STOCK_SCANNER_WORDS and matches stock.json", () => {
    const locale = JSON.parse(
      Deno.readTextFileSync("src/locales/en/stock.json"),
    ) as Record<string, string>;
    const translated = STOCK_SCANNER_WORD_TABLE.translate((key, ...holes) => {
      const value = locale[key];
      expect(typeof value).toBe("string");
      const foundHoles = [...(value ?? "").matchAll(/\{(\w+)\}/g)]
        .map((m) => m[1]!)
        .toSorted();
      expect(foundHoles).toEqual([...holes].toSorted());
      return value ?? "";
    });
    const parsed = v.parse(StockScannerWordsSchema, translated);
    const wording = stockScannerWording(parsed);
    expect(wording.word("cameraStopped")).toBe(
      locale[STOCK_SCANNER_WORDS.cameraStopped.key],
    );
    expect(wording.format("movedOk", { path: "A1", sku: "T-1" })).toContain(
      "T-1",
    );
    expect(wording.format("movedOk", { path: "A1", sku: "T-1" })).toContain(
      "A1",
    );
  });
});
