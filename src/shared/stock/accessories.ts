// effects: pure
/** The rules and wire shapes of stock item kit links. Any non-retired item
 *  can link to another as an accessory in a directed acyclic graph. An
 *  accessory can be packed inside at most one parent at a time. */

import * as v from "valibot";
import type { FormParams } from "#shared/form-data.ts";
import { reachableFrom } from "#shared/graph.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  STOCK_ITEM_MACHINE,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import {
  type TrackingMode,
  UNIT_QUANTITY,
  UNIT_TRACKING_MODE,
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

/** Why an accessory link command writes nothing. */
export type StockAccessoryFailure =
  | "accessory_already_attached"
  | "accessory_missing"
  | "accessory_quantity_unit"
  | "accessory_retired"
  | "already_packed"
  | "kit_cycle"
  | "notFound"
  | "parent_retired";

/* jscpd:ignore-start -- static data, not code */
/** The HTTP status of each reason that a kit link command writes nothing. */
export const STOCK_ACCESSORY_FAILURE_STATUS = {
  accessory_already_attached: 409,
  accessory_missing: 400,
  accessory_quantity_unit: 400,
  accessory_retired: 409,
  already_packed: 409,
  kit_cycle: 400,
  notFound: 404,
  parent_retired: 409,
} as const satisfies Record<StockAccessoryFailure, number>;
/* jscpd:ignore-end */

const PositiveWholeNumber = v.pipe(v.number(), v.integer(), v.minValue(1));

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
  quantity_required: v.optional(PositiveWholeNumber, UNIT_QUANTITY),
  required_in_kit: v.optional(v.boolean(), false),
});

/** The body of a request that updates the options of one kit link. */
export const UpdateAccessoryBodySchema = v.object({
  packed_inside_parent: v.optional(v.boolean()),
  quantity_required: v.optional(PositiveWholeNumber),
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
  const rawId = parseSignedInt(form.getString("accessoryItemId").trim());
  const rawQty = form.getString("quantityRequired").trim();
  const parsedQty = rawQty === "" ? UNIT_QUANTITY : parseSignedInt(rawQty);
  const parsed = v.safeParse(AttachAccessoryBodySchema, {
    accessory_item_id: rawId,
    packed_inside_parent: form.getString("packedInsideParent") === "true",
    quantity_required: parsedQty,
    required_in_kit: form.getString("requiredInKit") === "true",
  });
  if (!parsed.success) {
    const firstKey = parsed.issues[0]?.path?.[0]?.key;
    return errorResult(
      firstKey === "quantity_required"
        ? "quantity_invalid"
        : "accessory_missing",
    );
  }
  return okResult({
    accessoryItemId: parsed.output.accessory_item_id,
    ...kitOptionsFromWire(parsed.output),
  });
};

/** Adjacency list from each accessory id to all of its direct parent ids. */
const parentsByAccessory = (
  edges: readonly KitEdge[],
): ReadonlyMap<number, readonly number[]> => {
  const grouped = Map.groupBy(edges, (edge) => edge.accessoryItemId);
  return new Map(
    [...grouped.entries()].map(([accessoryId, links]) => [
      accessoryId,
      links.map((link) => link.parentItemId),
    ]),
  );
};

/** Every item id at or above `startId` in the kit graph (including `startId`).
 *  Uses iterative BFS so cycles in corrupted data cannot blow the stack. */
export const ancestorsOf = (
  edges: readonly KitEdge[],
  startId: number,
): ReadonlySet<number> => {
  const parents = parentsByAccessory(edges);
  return new Set([
    startId,
    ...reachableFrom(startId, (id) => parents.get(id) ?? []),
  ]);
};

/** Why `options` cannot be saved on the link `(parentId, accessory.id)`, or
 *  null when valid. `packedParentId` is the parent that currently packs this
 *  accessory, or null when none does. */
const linkOptionsRefusalOrNull = (
  accessory: Pick<KitItemSummary, "trackingMode">,
  packedParentId: number | null,
  parentId: number,
  options: KitLinkOptions,
): StockAccessoryFailure | null => {
  if (
    accessory.trackingMode === UNIT_TRACKING_MODE &&
    options.quantityRequired !== UNIT_QUANTITY
  ) {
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
  readonly accessory: KitItemSummary | null;
  readonly edges: readonly KitEdge[];
  readonly options: KitLinkOptions;
  readonly packedParentId: number | null;
  readonly parent: KitItemSummary | null;
}): StockAccessoryFailure | null => {
  const { accessory, edges, options, packedParentId, parent } = facts;
  if (parent === null) return "notFound";
  if (accessory === null) return "accessory_missing";
  if (ancestorsOf(edges, parent.id).has(accessory.id)) return "kit_cycle";
  if (
    edges.some(
      (edge) =>
        edge.parentItemId === parent.id &&
        edge.accessoryItemId === accessory.id,
    )
  ) {
    return "accessory_already_attached";
  }
  if (STOCK_ITEM_MACHINE.deletable(parent)) return "parent_retired";
  if (STOCK_ITEM_MACHINE.deletable(accessory)) return "accessory_retired";
  return linkOptionsRefusalOrNull(
    accessory,
    packedParentId,
    parent.id,
    options,
  );
};

/** Why updating an existing link is refused, or null when permitted. */
export const updateAccessoryRefusalOrNull = (facts: {
  readonly accessory: KitItemSummary;
  readonly options: KitLinkOptions;
  readonly packedParentId: number | null;
  readonly parentId: number;
}): StockAccessoryFailure | null =>
  linkOptionsRefusalOrNull(
    facts.accessory,
    facts.packedParentId,
    facts.parentId,
    facts.options,
  );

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
