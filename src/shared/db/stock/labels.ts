/**
 * Load rendered QR labels for any print source: one item, one item with its
 * kit, one location, one location subtree, all locations, or filtered items.
 * Shared by the HTML print sheet and the JSON API.
 */

import { pick } from "@std/collections";
import { readBatch } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { allKitLinksQuery } from "#db/stock/accessories.ts";
import { queryFilteredStockItems } from "#db/stock/query.ts";
import {
  byId,
  fieldById,
  groupToMap,
  requiredMapValue,
  sortedNumbers,
} from "#fp";
import { getEffectiveDomain } from "#shared/config.ts";
import { reachableFrom } from "#shared/graph.ts";
import { generateQrSvg } from "#shared/qr.ts";
import { okResult, type Result } from "#shared/result.ts";
import { inTreeOrder, locationSubtreeIds } from "#shared/stock/hierarchy.ts";
import {
  parseStockLabelQuery,
  STOCK_LABEL_PRESETS,
  type StockLabel,
  type StockLabelPreset,
  type StockLabelQuery,
  stockScanUrl,
} from "#shared/stock/labels-and-scans.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";

type LabelRecordFields = {
  readonly id: number;
  readonly name: string;
  readonly scanToken: string;
};

const renderLabel = (
  domain: string,
  kind: StockTargetKind,
  code: string,
  subtitle: string,
  row: LabelRecordFields,
): StockLabel => {
  const scanUrl = stockScanUrl(domain, kind, row.scanToken);
  return {
    ...pick(row, ["id", "name", "scanToken"]),
    code,
    kind,
    scanUrl,
    subtitle,
    svg: generateQrSvg(scanUrl),
  };
};

const labelItemsQuery = () =>
  from(tables.stock_items)
    .sortedBy("id")
    .pick("id", "locationId", "name", "scanToken", "sku");

const labelLocationsQuery = () =>
  from(tables.stock_locations)
    .sortedBy("id")
    .pick("id", "kind", "name", "parentId", "path", "scanToken");

/** Load labels for one validated label sheet query, or null when an explicit
 *  item or location id does not exist. */
const loadStockLabels = async (
  query: StockLabelQuery,
): Promise<StockLabel[] | null> => {
  const domain = getEffectiveDomain();
  const toItemLabel =
    (locationPathById: ReadonlyMap<number, string>) =>
    (
      item: LabelRecordFields & {
        readonly locationId: number;
        readonly sku: string;
      },
    ): StockLabel =>
      renderLabel(
        domain,
        "stock_item",
        item.sku,
        requiredMapValue(locationPathById, item.locationId),
        item,
      );
  const toLocationLabel = (
    loc: LabelRecordFields & { readonly kind: string; readonly path: string },
  ): StockLabel =>
    renderLabel(domain, "stock_location", loc.path, loc.kind, loc);

  if (query.source === "items") {
    const loaded = await queryFilteredStockItems(query.filters, {
      includeKitReadiness: query.filters.kitState !== null,
    });
    return loaded.items.map(toItemLabel(loaded.locationPathById));
  }
  if (query.source === "locations" || query.source === "location") {
    const [locations] = await readBatch([labelLocationsQuery()]);
    const ordered = inTreeOrder(locations);
    if (query.source === "locations") return ordered.map(toLocationLabel);
    const target = ordered.find((loc) => loc.id === query.id);
    if (target === undefined) return null;
    if (!query.includeRelated) return [toLocationLabel(target)];
    const subtree = locationSubtreeIds(locations, query.id);
    return ordered.filter((loc) => subtree.has(loc.id)).map(toLocationLabel);
  }
  const [items, locations, links] = await readBatch([
    labelItemsQuery(),
    labelLocationsQuery(),
    allKitLinksQuery(),
  ]);
  const itemsById = byId(items);
  const root = itemsById.get(query.id);
  if (root === undefined) return null;
  const formatItem = toItemLabel(fieldById("path")(locations));
  if (!query.includeRelated) return [formatItem(root)];
  const outgoing = groupToMap(
    (link: (typeof links)[number]) => link.parentItemId,
    (link) => link.accessoryItemId,
  )(links);
  const descendants = sortedNumbers([
    ...reachableFrom(query.id, (id) => outgoing.get(id) ?? []),
  ]);
  return [
    root,
    ...descendants.map((id) => requiredMapValue(itemsById, id)),
  ].map(formatItem);
};

export type LoadedStockLabels = {
  readonly labels: readonly StockLabel[];
  readonly preset: StockLabelPreset;
};

/** Parse label query parameters with the site's Attributes flag and load labels. */
export const loadStockLabelsForParams = async (
  params: URLSearchParams,
): Promise<Result<LoadedStockLabels | null>> => {
  const parsed = parseStockLabelQuery(params, {
    attributesEnabled: settingsRead.features.attributes,
  });
  if (!parsed.ok) return parsed;
  const labels = await loadStockLabels(parsed.value);
  return okResult(
    labels === null
      ? null
      : { labels, preset: STOCK_LABEL_PRESETS[parsed.value.preset] },
  );
};
