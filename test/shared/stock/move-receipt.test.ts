import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  emptyRecordedMoveReceipt,
  encodeStoredMoveReceipt,
  parseStoredMoveReceipt,
  projectMoveResponse,
  publicMoveReceiptOf,
  ReceiptEvidenceSchema,
  RecordedMoveReceiptSchema,
  ScannerMoveResponseSchema,
  type StoredMoveReceipt,
} from "#shared/stock/move-receipt.ts";
import { ScannerItemWireSchema, serializeWire } from "#shared/stock/wire.ts";
import { CAP, ITEM_INSPECT } from "#test/ui/client/stock-scanner-fixtures.ts";

const wireMove = serializeWire(ScannerMoveResponseSchema);

const RECORDED_STORED: StoredMoveReceipt = {
  allowOverload: false,
  destinationId: 2,
  destinationPath: "WH1/B2",
  includeAccessories: true,
  kind: "recorded",
  movedAccessories: [{ id: 9, name: "Cables", revision: 2, sku: "CAB-1" }],
  partialMoves: [{ count: 2, out: 3, sku: "CAB-1" }],
  skippedAccessories: [
    { id: 10, name: "Mic", reason: "not_movable", sku: "MIC-1" },
  ],
  sku: "SPK-1",
  version: 1,
};

const WIRE_RECORDED_RECEIPT = {
  destination_id: 2,
  destination_path: "WH1/B2",
  kind: "recorded" as const,
  moved_accessories: [{ id: 9, name: "Cables", revision: 2, sku: "CAB-1" }],
  partial_moves: [{ count: 2, out: 3, sku: "CAB-1" }],
  skipped_accessories: [
    { id: 10, name: "Mic", reason: "not_movable" as const, sku: "MIC-1" },
  ],
  sku: "SPK-1",
  version: 1 as const,
};

describe("shared > stock > move-receipt", () => {
  it("validates recorded receipts and rejects near misses or leaked command options", () => {
    expect(
      v.safeParse(RecordedMoveReceiptSchema, WIRE_RECORDED_RECEIPT).success,
    ).toBe(true);
    expect(
      v.safeParse(ReceiptEvidenceSchema, { kind: "legacy_unknown" }).success,
    ).toBe(true);

    const { skipped_accessories: _droppedSkips, ...withoutSkips } =
      WIRE_RECORDED_RECEIPT;
    expect(v.safeParse(RecordedMoveReceiptSchema, withoutSkips).success).toBe(
      false,
    );

    const { partial_moves: _droppedPartials, ...withoutPartials } =
      WIRE_RECORDED_RECEIPT;
    expect(
      v.safeParse(RecordedMoveReceiptSchema, withoutPartials).success,
    ).toBe(false);

    expect(
      v.safeParse(RecordedMoveReceiptSchema, {
        ...WIRE_RECORDED_RECEIPT,
        version: 2,
      }).success,
    ).toBe(false);

    expect(
      v.safeParse(RecordedMoveReceiptSchema, {
        ...WIRE_RECORDED_RECEIPT,
        include_accessories: true,
      }).success,
    ).toBe(false);
  });

  it("round-trips stored receipts, strips private options publicly, and throws on malformed stored payloads", () => {
    const raw = encodeStoredMoveReceipt(RECORDED_STORED);
    const parsed = parseStoredMoveReceipt(raw);
    expect(parsed).toEqual(RECORDED_STORED);

    const pub = publicMoveReceiptOf(parsed);
    expect(pub).not.toHaveProperty("allowOverload");
    expect(pub).not.toHaveProperty("includeAccessories");
    expect(pub.sku).toBe("SPK-1");
    expect(pub.partialMoves).toEqual([{ count: 2, out: 3, sku: "CAB-1" }]);

    expect(() => parseStoredMoveReceipt("{not-json")).toThrow(
      "Stored stock move receipt is not valid JSON",
    );
    expect(() =>
      parseStoredMoveReceipt(JSON.stringify({ kind: "recorded", version: 2 })),
    ).toThrow();
  });

  it("projects recorded and legacy_unknown move responses and rejects unknown with fake empty lists", () => {
    const item = v.parse(ScannerItemWireSchema, ITEM_INSPECT().item);
    const capacity = CAP(false, 1000);

    const withPartials = wireMove(
      projectMoveResponse({
        currentLocationPath: "WH1/B3",
        item,
        locationCapacity: capacity,
        receipt: publicMoveReceiptOf(RECORDED_STORED),
        replayed: true,
      }),
    );
    expect(withPartials.receipt).toEqual(WIRE_RECORDED_RECEIPT);
    if (!("moved_accessories" in withPartials)) {
      throw new Error("Expected recorded move response arm");
    }
    expect(withPartials.partial_moves).toEqual(
      WIRE_RECORDED_RECEIPT.partial_moves,
    );
    expect(withPartials.moved_accessories).toEqual(
      WIRE_RECORDED_RECEIPT.moved_accessories,
    );
    expect(withPartials.skipped_accessories).toEqual(
      WIRE_RECORDED_RECEIPT.skipped_accessories,
    );

    const empty = wireMove(
      projectMoveResponse({
        currentLocationPath: "WH1/B2",
        item,
        locationCapacity: capacity,
        receipt: emptyRecordedMoveReceipt("SPK-1", { id: 2, path: "WH1/B2" }),
        replayed: false,
      }),
    );
    expect("partial_moves" in empty).toBe(false);

    const legacy = wireMove(
      projectMoveResponse({
        currentLocationPath: "WH1/B3",
        item,
        locationCapacity: capacity,
        receipt: { kind: "legacy_unknown" },
        replayed: true,
      }),
    );
    expect(legacy.receipt).toEqual({ kind: "legacy_unknown" });
    expect("moved_accessories" in legacy).toBe(false);
    expect("skipped_accessories" in legacy).toBe(false);
    expect("partial_moves" in legacy).toBe(false);

    // Schema refuses translating legacy_unknown into empty accessory arrays.
    expect(
      v.safeParse(ScannerMoveResponseSchema, {
        ...legacy,
        moved_accessories: [],
        skipped_accessories: [],
      }).success,
    ).toBe(false);
  });
});
