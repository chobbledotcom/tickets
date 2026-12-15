// effects: pure
/** The rules and wire shapes of stock item kit links. Any non-retired item
 *  can link to another as an accessory in a directed acyclic graph. An
 *  accessory can be packed inside at most one parent at a time. */

import * as v from "valibot";
import { groupToMap, sortedNumbers } from "#fp";
import { camelCaseKeys } from "#shared/column-names.ts";
import type { FormParams } from "#shared/form-data.ts";
import { reachableFrom } from "#shared/graph.ts";
import { okResult, type Result } from "#shared/result.ts";
import {
  STOCK_ITEM_MACHINE,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import {
  PositiveWholeNumber,
  parseFormWithSchema,
  quantityExceedsUnit,
  readOptionalQuantityField,
  StockQuantitySchema,
  type TrackingMode,
  UNIT_QUANTITY,
} from "#shared/stock/primitives.ts";
import type { StatusState } from "#shared/stock/status-machine.ts";
import { parseSignedInt } from "#shared/validation/number.ts";

/** One stored edge in the kit graph, as its two item ids. */
export type KitEdge = {
  readonly accessoryItemId: number;
  readonly parentItemId: number;
};

/** The fields of one item that kit link rules read. */
export type KitItemSummary = StatusState<StockItemStatus> & {
  readonly id: number;
  readonly trackingMode: TrackingMode;
};

/** The mutable properties of one kit link. */
export type KitLinkOptions = {
  readonly packedInsideParent: boolean;
  readonly quantityRequired: number;
  readonly requiredInKit: boolean;
};

/* jscpd:ignore-start -- static data, not code */
/** The HTTP status of each reason that a kit link command writes nothing. */
export const STOCK_ACCESSORY_FAILURE_STATUS = {
  accessory_already_attached: 409,
  accessory_missing: 400,
  accessory_quantity_unit: 400,
  accessory_retired: 409,
  already_packed: 409,
  kit_cycle: 400,
  kit_quantity_overflow: 400,
  notFound: 404,
  parent_retired: 409,
} as const;
/* jscpd:ignore-end */

/** Why an accessory link command writes nothing. */
export type StockAccessoryFailure = keyof typeof STOCK_ACCESSORY_FAILURE_STATUS;

/** One kit link as the admin API answers with it. */
export const StockItemAccessoryRowSchema = v.object({
  accessory_item_id: PositiveWholeNumber,
  packed_inside_parent: v.boolean(),
  parent_item_id: PositiveWholeNumber,
  quantity_required: PositiveWholeNumber,
  required_in_kit: v.boolean(),
});

/** The body of a request that attaches an accessory to a parent item. */
export const AttachAccessoryBodySchema = v.object({
  accessory_item_id: PositiveWholeNumber,
  packed_inside_parent: v.optional(v.boolean(), false),
  quantity_required: v.optional(StockQuantitySchema, UNIT_QUANTITY),
  required_in_kit: v.optional(v.boolean(), false),
});

/** The body of a request that updates the options of one kit link. */
export const UpdateAccessoryBodySchema = v.object({
  packed_inside_parent: v.optional(v.boolean()),
  quantity_required: v.optional(StockQuantitySchema),
  required_in_kit: v.optional(v.boolean()),
});

/** Map wire-named kit link options (complete or sparse) to camelCase. */
export const kitOptionsFromWire = <
  Body extends {
    readonly packed_inside_parent?: boolean | undefined;
    readonly quantity_required?: number | undefined;
    readonly required_in_kit?: boolean | undefined;
  },
>(
  body: Body,
): {
  readonly packedInsideParent: Body["packed_inside_parent"];
  readonly quantityRequired: Body["quantity_required"];
  readonly requiredInKit: Body["required_in_kit"];
} => ({
  packedInsideParent: body.packed_inside_parent,
  quantityRequired: body.quantity_required,
  requiredInKit: body.required_in_kit,
});

/** Read and validate the HTML Attach accessory form against the API body
 *  schema so both doors apply the same whole-number and default rules. */
export const readAttachAccessoryForm = (
  form: FormParams,
): Result<
  KitLinkOptions & { readonly accessoryItemId: number },
  "accessory_missing" | "quantity_invalid"
> => {
  const parsed = parseFormWithSchema(
    AttachAccessoryBodySchema,
    {
      accessory_item_id: parseSignedInt(form.getString("accessoryItemId")),
      packed_inside_parent: form.getString("packedInsideParent") === "true",
      quantity_required: readOptionalQuantityField(form),
      required_in_kit: form.getString("requiredInKit") === "true",
    },
    { quantity_required: "quantity_invalid" },
    "accessory_missing",
  );
  return parsed.ok ? okResult(camelCaseKeys(parsed.value)) : parsed;
};

const reachableKitIds = (
  edges: readonly KitEdge[],
  startId: number,
  fromId: (edge: KitEdge) => number,
  toId: (edge: KitEdge) => number,
): ReadonlySet<number> => {
  const adjacent = groupToMap(fromId, toId)(edges);
  return reachableFrom(startId, (id) => adjacent.get(id) ?? []);
};

/** Every item id at or above `startId` in the kit graph (including `startId`).
 *  Uses iterative BFS so cycles in corrupted data cannot blow the stack. */
export const ancestorsOf = (
  edges: readonly KitEdge[],
  startId: number,
): ReadonlySet<number> =>
  new Set([
    startId,
    ...reachableKitIds(
      edges,
      startId,
      (edge) => edge.accessoryItemId,
      (edge) => edge.parentItemId,
    ),
  ]);

/** The id of every item below `rootId` in the kit graph, in ascending
 *  order. It leaves out `rootId`. */
export const kitDescendantIds = (
  edges: readonly KitEdge[],
  rootId: number,
): number[] =>
  sortedNumbers([
    ...reachableKitIds(
      edges,
      rootId,
      (edge) => edge.parentItemId,
      (edge) => edge.accessoryItemId,
    ),
  ]);

/** Why updating an existing link is refused, or null when permitted. */
export const updateAccessoryRefusalOrNull = ({
  accessory,
  options,
  packedParentId,
  parentId,
}: {
  readonly accessory: Pick<KitItemSummary, "trackingMode">;
  readonly options: KitLinkOptions;
  readonly packedParentId: number | null;
  readonly parentId: number;
}): StockAccessoryFailure | null => {
  if (quantityExceedsUnit(accessory.trackingMode, options.quantityRequired)) {
    return "accessory_quantity_unit";
  }
  if (
    options.packedInsideParent &&
    packedParentId !== null &&
    packedParentId !== parentId
  ) {
    return "already_packed";
  }
  return null;
};

/** Why attaching `accessory` to `parent` is refused, or null when permitted. */
export const attachAccessoryRefusalOrNull = (facts: {
  readonly accessory: KitItemSummary;
  readonly alreadyAttached: boolean;
  readonly options: KitLinkOptions;
  readonly packedParentId: number | null;
  readonly parent: KitItemSummary;
  readonly wouldCreateCycle: boolean;
}): StockAccessoryFailure | null => {
  const { accessory, options, packedParentId, parent } = facts;
  if (facts.wouldCreateCycle) return "kit_cycle";
  if (facts.alreadyAttached) return "accessory_already_attached";
  if (STOCK_ITEM_MACHINE.deletable(parent)) return "parent_retired";
  if (STOCK_ITEM_MACHINE.deletable(accessory)) return "accessory_retired";
  return updateAccessoryRefusalOrNull({
    accessory,
    options,
    packedParentId,
    parentId: parent.id,
  });
};

/** Return one item id from each kit edge that is marked required in the kit. */
export const requiredKitItemIds = <
  Link extends { readonly requiredInKit: boolean },
>(
  links: readonly Link[],
  itemIdOf: (link: Link) => number,
): number[] => links.filter((link) => link.requiredInKit).map(itemIdOf);

/** The items that can be attached as accessories of `parentId` without
 *  creating a cycle, duplicating an edge, or linking a retired item. */
export const attachableAccessoryChoices = <
  Item extends { readonly id: number; readonly status: StockItemStatus },
>(
  parentId: number,
  items: readonly Item[],
  edges: readonly KitEdge[],
): Item[] => {
  const blocked = ancestorsOf(edges, parentId);
  const direct = new Set(
    edges
      .filter((edge) => edge.parentItemId === parentId)
      .map((edge) => edge.accessoryItemId),
  );
  return items.filter(
    (item) =>
      !STOCK_ITEM_MACHINE.deletable(item) &&
      !blocked.has(item.id) &&
      !direct.has(item.id),
  );
};
