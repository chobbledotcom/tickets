/** Pure rules of the stock item kit accessory DAG. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { FormParams } from "#shared/form-data.ts";
import {
  AttachAccessoryBodySchema,
  attachAccessoryRefusalOrNull,
  attachableAccessoryChoices,
  type KitItemSummary,
  type KitLinkOptions,
  kitOptionsFromWire,
  readAttachAccessoryForm,
  STOCK_ACCESSORY_FAILURE_STATUS,
  StockItemAccessoryRowSchema,
  UpdateAccessoryBodySchema,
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
  describe("attachAccessoryRefusalOrNull", () => {
    const valid = {
      accessory: BULK,
      alreadyAttached: false,
      options: DEFAULT_OPTIONS,
      packedParentId: null,
      parent: UNIT,
      wouldCreateCycle: false,
    };

    it("allows a shared accessory that stays outside this parent", () => {
      expect(
        attachAccessoryRefusalOrNull({
          ...valid,
          options: { ...DEFAULT_OPTIONS, quantityRequired: 3 },
          packedParentId: 9,
        }),
      ).toBeNull();
    });

    it("refuses cycles before duplicates and duplicates before retired items", () => {
      const duplicate = {
        ...valid,
        alreadyAttached: true,
        parent: { ...UNIT, status: "retired" as const },
      };
      expect(
        attachAccessoryRefusalOrNull({ ...duplicate, wouldCreateCycle: true }),
      ).toBe("kit_cycle");
      expect(attachAccessoryRefusalOrNull(duplicate)).toBe(
        "accessory_already_attached",
      );
    });

    it("checks the parent before the accessory and the status before the options", () => {
      const retiredAccessory = {
        ...valid,
        accessory: { ...BULK, status: "retired" as const },
        options: { ...DEFAULT_OPTIONS, packedInsideParent: true },
        packedParentId: 9,
      };
      expect(
        attachAccessoryRefusalOrNull({
          ...retiredAccessory,
          parent: { ...UNIT, status: "retired" },
        }),
      ).toBe("parent_retired");
      expect(attachAccessoryRefusalOrNull(retiredAccessory)).toBe(
        "accessory_retired",
      );
    });

    it("checks unit quantity before a second packed parent", () => {
      const packed = {
        ...valid,
        options: {
          ...DEFAULT_OPTIONS,
          packedInsideParent: true,
          quantityRequired: 2,
        },
        packedParentId: 9,
      };
      expect(
        attachAccessoryRefusalOrNull({
          ...packed,
          accessory: UNIT,
          parent: BULK,
        }),
      ).toBe("accessory_quantity_unit");
      expect(attachAccessoryRefusalOrNull(packed)).toBe("already_packed");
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
    const items = [
      { id: 1, status: "available" as const },
      { id: 2, status: "available" as const },
      { id: 3, status: "available" as const },
      { id: 4, status: "available" as const },
      { id: 5, status: "retired" as const },
      { id: 6, status: "available" as const },
    ];

    it("excludes self, diamond ancestors, existing direct children, and retired items", () => {
      const edges = [
        { accessoryItemId: 2, parentItemId: 1 },
        { accessoryItemId: 3, parentItemId: 1 },
        { accessoryItemId: 4, parentItemId: 2 },
        { accessoryItemId: 4, parentItemId: 3 },
        { accessoryItemId: 6, parentItemId: 4 },
      ];
      expect(
        attachableAccessoryChoices(4, items, edges).map((item) => item.id),
      ).toEqual([]);
      expect(
        attachableAccessoryChoices(2, items, edges).map((item) => item.id),
      ).toEqual([3, 6]);
    });

    it("terminates even if corrupted data already contains a cycle", () => {
      const edges = [
        { accessoryItemId: 2, parentItemId: 1 },
        { accessoryItemId: 1, parentItemId: 2 },
      ];
      expect(
        attachableAccessoryChoices(1, items, edges).map((item) => item.id),
      ).toEqual([3, 4, 6]);
    });
  });

  it("applies default link options", () => {
    expect(
      v.parse(AttachAccessoryBodySchema, { accessory_item_id: 1 }),
    ).toEqual({
      accessory_item_id: 1,
      packed_inside_parent: false,
      quantity_required: 1,
      required_in_kit: false,
    });
  });

  it("limits new quantities without limiting IDs or old accessory links", () => {
    const maximum = Number.MAX_SAFE_INTEGER;
    expect(
      v.parse(AttachAccessoryBodySchema, {
        accessory_item_id: maximum,
        quantity_required: 10_000,
      }),
    ).toMatchObject({ accessory_item_id: maximum, quantity_required: 10_000 });
    expect(
      v.parse(UpdateAccessoryBodySchema, { quantity_required: 10_000 }),
    ).toEqual({ quantity_required: 10_000 });
    const stored = {
      accessory_item_id: 2,
      packed_inside_parent: false,
      parent_item_id: 1,
      quantity_required: 10_001,
      required_in_kit: true,
    };
    expect(v.parse(StockItemAccessoryRowSchema, stored)).toEqual(stored);
    for (const invalid of [-1, 0, 1.5, maximum + 1]) {
      expect(
        v.is(AttachAccessoryBodySchema, { accessory_item_id: invalid }),
      ).toBe(false);
    }
    for (const invalid of [-1, 0, 1.5, 10_001]) {
      expect(
        v.is(AttachAccessoryBodySchema, {
          accessory_item_id: 1,
          quantity_required: invalid,
        }),
      ).toBe(false);
      expect(
        v.is(UpdateAccessoryBodySchema, { quantity_required: invalid }),
      ).toBe(false);
    }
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
