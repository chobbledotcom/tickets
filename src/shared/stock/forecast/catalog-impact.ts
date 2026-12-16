// effects: pure
/** Pure before/after impact calculator and wire conflict schema for pool
 *  membership, kit accessory, and listing-stock link edits on active orders. */

import * as v from "valibot";
import { byId, requiredMapValue } from "#fp";
import type {
  AllocationCoreFields,
  BookingAttendeeIdentity,
  BookingWindow,
} from "#shared/stock/allocations/rules.ts";
import {
  bookingRequirementsOf,
  creditableRowsFor,
  creditBookingAllocations,
  type DemandCatalog,
  type DemandItem,
  parseResourceKey,
  type StockResourceKey,
  StockResourceKindSchema,
} from "#shared/stock/forecast/demand.ts";
import { stockItemLabel } from "#shared/stock/format.ts";
import { activeBookingsOf, groupByBooking } from "#shared/stock/plan/verify.ts";
import {
  NonNegativeWholeNumber,
  PositiveWholeNumber,
} from "#shared/stock/primitives.ts";
import { serializeWire } from "#shared/stock/wire.ts";

export type CatalogImpactBooking = BookingAttendeeIdentity & {
  readonly listingId: number;
  readonly quantity: number;
  readonly refunded: boolean;
  readonly window: BookingWindow;
};

export type CatalogResourceDiff = {
  readonly afterAllocated: number;
  readonly afterRequired: number;
  readonly beforeAllocated: number;
  readonly beforeRequired: number;
  readonly resourceId: number;
  readonly resourceKind: "item" | "pool";
  readonly resourceName: string;
};

export type CatalogImpactEntry = BookingAttendeeIdentity & {
  readonly changes: readonly CatalogResourceDiff[];
  readonly window: BookingWindow;
};

export type CatalogEditImpact = {
  readonly affected: readonly CatalogImpactEntry[];
  readonly fingerprint: string;
};

type ListingLinkPair<
  Kind extends string,
  Key extends "poolId" | "stockItemId",
> =
  | ({
      readonly kind: `${Kind}_save`;
      readonly listingId: number;
      readonly quantityRequired: number;
    } & Record<Key, number>)
  | ({ readonly kind: `${Kind}_detach`; readonly listingId: number } & Record<
      Key,
      number
    >);

/** One pending catalog edit checked against active customer orders. */
export type CatalogEditChange =
  | {
      readonly itemId: number;
      readonly kind: "item_pool";
      readonly nextPoolId: number | null;
    }
  | {
      readonly accessoryItemId: number;
      readonly kind: "kit_save";
      readonly parentItemId: number;
      readonly quantityRequired: number;
      readonly requiredInKit: boolean;
    }
  | {
      readonly accessoryItemId: number;
      readonly kind: "kit_detach";
      readonly parentItemId: number;
    }
  | ListingLinkPair<"pool_listing", "poolId">
  | ListingLinkPair<"item_listing", "stockItemId">;

/** Expected refusal when a catalog edit alters active order credits or needs. */
export type CatalogImpactRefusal = {
  readonly impact: CatalogEditImpact;
};

export const isCatalogImpactRefusal = <Failure extends string>(
  error: Failure | CatalogImpactRefusal,
): error is CatalogImpactRefusal => typeof error !== "string";

/* jscpd:ignore-start -- static schema declarations */
/** 409 conflict body when a pool, kit, or listing link edit affects active orders. */
export const CatalogImpactConflictSchema = v.object({
  affected_orders: v.array(
    v.object({
      attendee_id: PositiveWholeNumber,
      changes: v.array(
        v.object({
          after_allocated: NonNegativeWholeNumber,
          after_required: NonNegativeWholeNumber,
          before_allocated: NonNegativeWholeNumber,
          before_required: NonNegativeWholeNumber,
          resource_id: PositiveWholeNumber,
          resource_kind: StockResourceKindSchema,
          resource_name: v.string(),
        }),
      ),
      listing_attendee_id: PositiveWholeNumber,
      listing_name: v.string(),
    }),
  ),
  code: v.literal("impact_confirmation_required"),
  confirm_impact: v.pipe(v.string(), v.minLength(1)),
  error: v.string(),
});
/* jscpd:ignore-end */

export const wireCatalogImpactConflict = serializeWire(
  CatalogImpactConflictSchema,
);

/** Apply one pending catalog edit cleanly to a copy of `catalog`. */
const patchLinks = <Key extends "itemLinks" | "kitLinks" | "poolLinks">(
  catalog: DemandCatalog<DemandItem>,
  key: Key,
  matches: (row: DemandCatalog<DemandItem>[Key][number]) => boolean,
  next: DemandCatalog<DemandItem>[Key][number] | null,
): DemandCatalog<DemandItem> => {
  const rest = catalog[key].filter((row) => !matches(row));
  return { ...catalog, [key]: next === null ? rest : [...rest, next] };
};

const patchListingLinks = <
  Key extends "itemLinks" | "poolLinks",
  IdKey extends "poolId" | "stockItemId",
>(
  catalog: DemandCatalog<DemandItem>,
  key: Key,
  idKey: IdKey,
  change: {
    readonly kind: string;
    readonly listingId: number;
    readonly quantityRequired?: number;
  } & Record<IdKey, number>,
): DemandCatalog<DemandItem> =>
  patchLinks(
    catalog,
    key,
    (link) =>
      (link as Record<IdKey, number>)[idKey] === change[idKey] &&
      link.listingId === change.listingId,
    change.quantityRequired === undefined
      ? null
      : ({
          [idKey]: change[idKey],
          listingId: change.listingId,
          quantityRequired: change.quantityRequired,
        } as DemandCatalog<DemandItem>[Key][number]),
  );

export const applyCatalogChange = (
  catalog: DemandCatalog<DemandItem>,
  change: CatalogEditChange,
): DemandCatalog<DemandItem> => {
  if (change.kind === "item_pool") {
    return {
      ...catalog,
      items: catalog.items.map((item) =>
        item.id === change.itemId
          ? { ...item, poolId: change.nextPoolId }
          : item,
      ),
    };
  }
  if (change.kind === "kit_save" || change.kind === "kit_detach") {
    return patchLinks(
      catalog,
      "kitLinks",
      (link) =>
        link.parentItemId === change.parentItemId &&
        link.accessoryItemId === change.accessoryItemId,
      change.kind === "kit_detach"
        ? null
        : {
            accessoryItemId: change.accessoryItemId,
            packedInsideParent: false,
            parentItemId: change.parentItemId,
            quantityRequired: change.quantityRequired,
            requiredInKit: change.requiredInKit,
          },
    );
  }
  if (
    change.kind === "pool_listing_save" ||
    change.kind === "pool_listing_detach"
  ) {
    return patchListingLinks(catalog, "poolLinks", "poolId", change);
  }
  return patchListingLinks(catalog, "itemLinks", "stockItemId", change);
};

type ImpactSide = {
  readonly allocated: ReadonlyMap<StockResourceKey, number>;
  readonly required: ReadonlyMap<StockResourceKey, number>;
};

const evaluateBookingOn = (
  catalog: DemandCatalog<DemandItem>,
  itemsById: ReadonlyMap<number, DemandItem>,
  allocsByBooking: ReadonlyMap<number, readonly AllocationCoreFields[]>,
) => {
  const requirementsFor = bookingRequirementsOf(catalog, itemsById);
  return (booking: CatalogImpactBooking): ImpactSide => {
    const rows = allocsByBooking.get(booking.listingAttendeeId) ?? [];
    const required = requirementsFor({
      committedAllocations: rows,
      listingId: booking.listingId,
      quantity: booking.quantity,
      refunded: booking.refunded,
    });
    return {
      allocated: creditBookingAllocations(
        required,
        creditableRowsFor(itemsById)(rows),
      ),
      required,
    };
  };
};

const resourceLabel = (
  key: StockResourceKey,
  itemsById: ReadonlyMap<number, DemandItem>,
  poolNames: ReadonlyMap<number, string>,
): string => {
  const { id, kind } = parseResourceKey(key);
  return kind === "pool"
    ? requiredMapValue(poolNames, id)
    : stockItemLabel(requiredMapValue(itemsById, id));
};

/** Compute all active non-refunded bookings whose required counts or credited
 *  allocations change between `beforeCatalog` and `afterCatalog`. */
export const computeCatalogEditImpact = (input: {
  readonly afterCatalog: DemandCatalog<DemandItem>;
  readonly allocations: readonly AllocationCoreFields[];
  readonly beforeCatalog: DemandCatalog<DemandItem>;
  readonly bookings: readonly CatalogImpactBooking[];
  readonly poolNames: ReadonlyMap<number, string>;
}): CatalogEditImpact => {
  const beforeItems = byId(input.beforeCatalog.items);
  const afterItems = byId(input.afterCatalog.items);
  const allocsByBooking = groupByBooking(input.allocations);
  const readBefore = evaluateBookingOn(
    input.beforeCatalog,
    beforeItems,
    allocsByBooking,
  );
  const readAfter = evaluateBookingOn(
    input.afterCatalog,
    afterItems,
    allocsByBooking,
  );
  const affected: readonly CatalogImpactEntry[] = activeBookingsOf(
    input.bookings,
  )
    .toSorted((a, b) => a.listingAttendeeId - b.listingAttendeeId)
    .flatMap((booking) => {
      const before = readBefore(booking);
      const after = readAfter(booking);
      const keys = [
        ...new Set([...before.required.keys(), ...after.required.keys()]),
      ].toSorted();
      const changes: readonly CatalogResourceDiff[] = keys.flatMap((key) => {
        const beforeRequired = before.required.get(key) ?? 0;
        const afterRequired = after.required.get(key) ?? 0;
        const beforeAllocated = before.allocated.get(key) ?? 0;
        const afterAllocated = after.allocated.get(key) ?? 0;
        if (
          beforeRequired === afterRequired &&
          beforeAllocated === afterAllocated
        ) {
          return [];
        }
        const { id, kind } = parseResourceKey(key);
        return [
          {
            afterAllocated,
            afterRequired,
            beforeAllocated,
            beforeRequired,
            resourceId: id,
            resourceKind: kind,
            resourceName: resourceLabel(
              key,
              afterItems.has(id) ? afterItems : beforeItems,
              input.poolNames,
            ),
          },
        ];
      });
      return changes.length === 0
        ? []
        : [
            {
              attendeeId: booking.attendeeId,
              attendeeName: booking.attendeeName,
              changes,
              listingAttendeeId: booking.listingAttendeeId,
              listingName: booking.listingName,
              window: booking.window,
            },
          ];
    });
  const fingerprint = JSON.stringify(
    affected.map((entry) => [
      entry.listingAttendeeId,
      entry.changes.map((c) => [
        c.resourceKind,
        c.resourceId,
        c.beforeRequired,
        c.afterRequired,
        c.beforeAllocated,
        c.afterAllocated,
      ]),
    ]),
  );
  return { affected, fingerprint };
};
