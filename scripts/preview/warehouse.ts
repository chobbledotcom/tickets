/**
 * The preview's warehouse example records: locations in a nested tree, stock
 * items linked and unlinked to the example listing, and status moves that
 * populate item history and location states. A later run keeps each existing
 * location (by path) and item (by SKU) without repeating writes.
 */

import * as v from "valibot";
import { requiredMapValue } from "#fp";
import {
  PREVIEW_STOCK_ITEMS,
  PREVIEW_STOCK_LOCATIONS,
} from "#scripts/preview/fixtures.ts";
import { foldInOrder, mapInOrder, namedStep } from "#scripts/preview/steps.ts";
import {
  type AdminApiTransport,
  adminApiCustomRoute,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";

const LOCATIONS = ADMIN_API_RESOURCES["stock-locations"];
const ITEMS = ADMIN_API_RESOURCES["stock-items"];

type StockResource = typeof LOCATIONS | typeof ITEMS;
type RevisionRow = {
  readonly id: number;
  readonly revision: number;
  readonly status: string;
};
type EnsuredStock<Spec, Row extends RevisionRow> = {
  readonly created: boolean;
  readonly key: string;
  readonly row: Row;
  readonly spec: Spec;
};

/** The report line for one seeded warehouse record. */
export const warehouseRecordLine = (
  noun: string,
  key: string,
  created: boolean,
  movedTo: string | null,
): string => {
  if (!created) return `${noun} ${key} kept.`;
  return movedTo === null
    ? `${noun} ${key} created.`
    : `${noun} ${key} created and set to ${movedTo}.`;
};

/** Ensure every stock record in one collection, keyed by a unique field
 *  (`path` for locations, `sku` for items). */
const ensureStockCollection = async <Spec, Row extends RevisionRow>(
  list: () => Promise<readonly Row[]>,
  keyOfRow: (row: Row) => string,
  specs: readonly Spec[],
  keyOfSpec: (spec: Spec) => string,
  create: (spec: Spec) => Promise<Row>,
): Promise<EnsuredStock<Spec, Row>[]> => {
  const existing = new Map((await list()).map((row) => [keyOfRow(row), row]));
  return mapInOrder(specs, (spec) => {
    const key = keyOfSpec(spec);
    return namedStep(key, async () => {
      const found = existing.get(key);
      if (found !== undefined) {
        return { created: false, key, row: found, spec };
      }
      return { created: true, key, row: await create(spec), spec };
    });
  });
};

/** Apply status moves to each newly created stock record and build its report
 *  line. Existing records are kept without writes. */
const transitionEnsured = <
  Entry extends StockResource,
  Row extends RevisionRow,
  Spec extends { readonly events: readonly string[] },
>(
  transport: AdminApiTransport,
  entry: Entry,
  unwrap: (answer: v.InferOutput<Entry["singleSchema"]>) => Row,
  noun: string,
  ensured: readonly EnsuredStock<Spec, Row>[],
): Promise<string[]> =>
  mapInOrder(ensured, ({ created, key, row, spec }) =>
    namedStep(key, async () => {
      if (!created) return warehouseRecordLine(noun, key, false, null);
      const finalRow = await foldInOrder(
        spec.events,
        row,
        async (current, event) =>
          unwrap(
            v.parse(
              entry.singleSchema,
              await adminApiCustomRoute(
                transport,
                entry,
                "transition",
                current.id,
                {},
                { event, revision: current.revision },
              ),
            ),
          ),
      );
      return warehouseRecordLine(
        noun,
        key,
        true,
        spec.events.length === 0 ? null : finalRow.status,
      );
    }),
  );

/** Ensure the preview's warehouse locations, stock items, and status moves.
 *  Items are placed while newly created locations are still In use, then
 *  locations move to their target statuses. */
export const ensureWarehouse = async ({
  listingId,
  transport,
}: {
  listingId: number;
  transport: AdminApiTransport;
}): Promise<string[]> => {
  const locations = await ensureStockCollection(
    async () => (await adminApiList(transport, LOCATIONS))["stock-locations"],
    (row) => v.parse(v.string(), row.path),
    PREVIEW_STOCK_LOCATIONS,
    (spec) => spec.path,
    async (spec) =>
      (
        await adminApiWrite(
          transport,
          LOCATIONS,
          "create",
          undefined,
          spec.body,
        )
      ).location,
  );
  const locationIdByPath = new Map(
    locations.map(({ key, row }) => [key, row.id]),
  );
  const items = await ensureStockCollection(
    async () => (await adminApiList(transport, ITEMS))["stock-items"],
    (row) => row.sku,
    PREVIEW_STOCK_ITEMS,
    (spec) => spec.body.sku,
    async (spec) =>
      (
        await adminApiWrite(transport, ITEMS, "create", undefined, {
          ...spec.body,
          listing_id: spec.linkListing ? listingId : null,
          location_id: requiredMapValue(locationIdByPath, spec.locationPath),
        })
      ).item,
  );
  const itemLines = await transitionEnsured(
    transport,
    ITEMS,
    ({ item }) => item,
    "Stock item",
    items,
  );
  const locationLines = await transitionEnsured(
    transport,
    LOCATIONS,
    ({ location }) => location,
    "Location",
    locations,
  );
  return [...locationLines, ...itemLines];
};
