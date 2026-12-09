/** Pure rules of the stock item kit accessory DAG. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { FormParams } from "#shared/form-data.ts";
import {
  AttachAccessoryBodySchema,
  ancestorsOf,
  attachAccessoryRefusalOrNull,
  attachableAccessoryChoices,
  type KitEdge,
  type KitItemSummary,
  type KitLinkOptions,
  kitOptionsFromWire,
  readAttachAccessoryForm,
  STOCK_ACCESSORY_FAILURE_STATUS,
  updateAccessoryRefusalOrNull,
} from "#shared/stock/accessories.ts";

const UNIT: KitItemSummary = {
  id: 1,
  status: "available",
  trackingMode: "unit",
};

const BULK: KitItemSummary = {
  id: 2,
  status: "available",
  trackingMode: "bulk",
};

const DEFAULT_OPTIONS: KitLinkOptions = {
  packedInsideParent: false,
  quantityRequired: 1,
  requiredInKit: true,
};

describe("stock item kit accessory rules", () => {
  describe("ancestorsOf", () => {
    it("walks multi-hop and diamond DAGs without duplicating nodes", () => {
      const edges: KitEdge[] = [
        { accessoryItemId: 2, parentItemId: 1 },
        { accessoryItemId: 3, parentItemId: 1 },
        { accessoryItemId: 4, parentItemId: 2 },
        { accessoryItemId: 4, parentItemId: 3 },
      ];
      expect([...ancestorsOf(edges, 4)].toSorted((a, b) => a - b)).toEqual([
        1, 2, 3, 4,
      ]);
      expect([...ancestorsOf(edges, 1)]).toEqual([1]);
    });

    it("terminates even if corrupted data already contains a cycle", () => {
      const edges: KitEdge[] = [
        { accessoryItemId: 2, parentItemId: 1 },
        { accessoryItemId: 1, parentItemId: 2 },
      ];
      expect([...ancestorsOf(edges, 1)].toSorted((a, b) => a - b)).toEqual([
        1, 2,
      ]);
    });
  });

  describe("attachAccessoryRefusalOrNull", () => {
    it("permits a valid link and multi-parent sharing", () => {
      const edges: KitEdge[] = [{ accessoryItemId: 2, parentItemId: 9 }];
      expect(
        attachAccessoryRefusalOrNull({
          accessory: BULK,
          edges,
          options: {
            packedInsideParent: false,
            quantityRequired: 3,
            requiredInKit: true,
          },
          packedParentId: 9,
          parent: UNIT,
        }),
      ).toBeNull();
    });

    it("refuses missing parent, missing accessory, self-link, cycle, and duplicate", () => {
      expect(
        attachAccessoryRefusalOrNull({
          accessory: BULK,
          edges: [],
          options: DEFAULT_OPTIONS,
          packedParentId: null,
          parent: null,
        }),
      ).toBe("notFound");
      expect(
        attachAccessoryRefusalOrNull({
          accessory: null,
          edges: [],
          options: DEFAULT_OPTIONS,
          packedParentId: null,
          parent: UNIT,
        }),
      ).toBe("accessory_missing");
      expect(
        attachAccessoryRefusalOrNull({
          accessory: UNIT,
          edges: [],
          options: DEFAULT_OPTIONS,
          packedParentId: null,
          parent: UNIT,
        }),
      ).toBe("kit_cycle");
      expect(
        attachAccessoryRefusalOrNull({
          accessory: UNIT,
          edges: [
            { accessoryItemId: 3, parentItemId: 1 },
            { accessoryItemId: 2, parentItemId: 3 },
          ],
          options: DEFAULT_OPTIONS,
          packedParentId: null,
          parent: BULK,
        }),
      ).toBe("kit_cycle");
      expect(
        attachAccessoryRefusalOrNull({
          accessory: BULK,
          edges: [{ accessoryItemId: 2, parentItemId: 1 }],
          options: DEFAULT_OPTIONS,
          packedParentId: null,
          parent: UNIT,
        }),
      ).toBe("accessory_already_attached");
    });

    it("refuses retired endpoints, unit quantity > 1, and second packed parent", () => {
      expect(
        attachAccessoryRefusalOrNull({
          accessory: BULK,
          edges: [],
          options: DEFAULT_OPTIONS,
          packedParentId: null,
          parent: { ...UNIT, status: "retired" },
        }),
      ).toBe("parent_retired");
      expect(
        attachAccessoryRefusalOrNull({
          accessory: { ...BULK, status: "retired" },
          edges: [],
          options: DEFAULT_OPTIONS,
          packedParentId: null,
          parent: UNIT,
        }),
      ).toBe("accessory_retired");
      expect(
        attachAccessoryRefusalOrNull({
          accessory: { ...UNIT, id: 5 },
          edges: [],
          options: { ...DEFAULT_OPTIONS, quantityRequired: 2 },
          packedParentId: null,
          parent: UNIT,
        }),
      ).toBe("accessory_quantity_unit");
      expect(
        attachAccessoryRefusalOrNull({
          accessory: BULK,
          edges: [],
          options: { ...DEFAULT_OPTIONS, packedInsideParent: true },
          packedParentId: 9,
          parent: UNIT,
        }),
      ).toBe("already_packed");
    });
  });

  describe("updateAccessoryRefusalOrNull", () => {
    it("allows updating an already-packed link on the same parent and refuses conflicts", () => {
      expect(
        updateAccessoryRefusalOrNull({
          accessory: BULK,
          options: {
            packedInsideParent: true,
            quantityRequired: 4,
            requiredInKit: false,
          },
          packedParentId: 1,
          parentId: 1,
        }),
      ).toBeNull();
      expect(
        updateAccessoryRefusalOrNull({
          accessory: BULK,
          options: { ...DEFAULT_OPTIONS, packedInsideParent: true },
          packedParentId: 9,
          parentId: 1,
        }),
      ).toBe("already_packed");
      expect(
        updateAccessoryRefusalOrNull({
          accessory: UNIT,
          options: { ...DEFAULT_OPTIONS, quantityRequired: 2 },
          packedParentId: null,
          parentId: 9,
        }),
      ).toBe("accessory_quantity_unit");
    });
  });

  describe("attachableAccessoryChoices", () => {
    it("excludes self, ancestors, existing direct children, and retired items", () => {
      const items = [
        { id: 1, status: "available" as const },
        { id: 2, status: "available" as const },
        { id: 3, status: "available" as const },
        { id: 4, status: "available" as const },
        { id: 5, status: "retired" as const },
      ];
      const edges: KitEdge[] = [
        { accessoryItemId: 2, parentItemId: 1 },
        { accessoryItemId: 3, parentItemId: 2 },
      ];
      expect(
        attachableAccessoryChoices(2, items, edges).map((item) => item.id),
      ).toEqual([4]);
    });
  });

  it("applies default link options and rejects non-positive whole numbers", () => {
    expect(
      v.parse(AttachAccessoryBodySchema, { accessory_item_id: 1 }),
    ).toEqual({
      accessory_item_id: 1,
      packed_inside_parent: false,
      quantity_required: 1,
      required_in_kit: false,
    });
    expect(
      v.safeParse(AttachAccessoryBodySchema, { accessory_item_id: 0 }).success,
    ).toBe(false);
  });

  it("reads the HTML attach form through the API body schema", () => {
    expect(
      readAttachAccessoryForm(
        new FormParams(
          new URLSearchParams({
            accessoryItemId: " 7 ",
            packedInsideParent: "true",
            quantityRequired: " 3 ",
            requiredInKit: "true",
          }),
        ),
      ),
    ).toEqual({
      ok: true,
      value: {
        accessoryItemId: 7,
        packedInsideParent: true,
        quantityRequired: 3,
        requiredInKit: true,
      },
    });
    expect(
      readAttachAccessoryForm(
        new FormParams(
          new URLSearchParams({
            accessoryItemId: "7",
            quantityRequired: "  ",
          }),
        ),
      ),
    ).toEqual({
      ok: true,
      value: {
        accessoryItemId: 7,
        packedInsideParent: false,
        quantityRequired: 1,
        requiredInKit: false,
      },
    });
    expect(
      readAttachAccessoryForm(
        new FormParams(new URLSearchParams({ accessoryItemId: "" })),
      ),
    ).toEqual({ error: "accessory_missing", ok: false });
    expect(
      readAttachAccessoryForm(
        new FormParams(
          new URLSearchParams({ accessoryItemId: "7", quantityRequired: "0" }),
        ),
      ),
    ).toEqual({ error: "quantity_invalid", ok: false });
    expect(
      kitOptionsFromWire({
        packed_inside_parent: true,
        quantity_required: 2,
        required_in_kit: false,
      }),
    ).toEqual({
      packedInsideParent: true,
      quantityRequired: 2,
      requiredInKit: false,
    });
  });

  it("assigns every accessory failure an HTTP status", () => {
    expect(STOCK_ACCESSORY_FAILURE_STATUS).toEqual({
      accessory_already_attached: 409,
      accessory_missing: 400,
      accessory_quantity_unit: 400,
      accessory_retired: 409,
      already_packed: 409,
      kit_cycle: 400,
      notFound: 404,
      parent_retired: 409,
    });
  });
});
