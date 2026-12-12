/**
 * Load rendered QR labels for any print source: one item, one item with its
 * kit, one location, one location subtree, all locations, or filtered items.
 * Shared by the HTML print sheet and the JSON API.
 */

import { pick } from "@std/collections";
import { readOneRow, readRows } from "#db/read.ts";
import { among, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { allKitLinksQuery } from "#db/stock/accessories.ts";
import { queryFilteredStockItems } from "#db/stock/query.ts";
import { byId, groupToMap, requiredMapValue, sortedNumbers } from "#fp";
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

const loadItemRowsWithPath = (ids: readonly number[]) =>
  readRows(
    from(tables.stock_items)
      .as("item")
      .join("location", tables.stock_locations, (item) =>
        equal(item.locationId, item.location.id),
      )
      .where((item) => among(item.id, [...ids]))
      .select((item) => ({
        id: item.id,
        locationPath: item.location.path,
        name: item.name,
        scanToken: item.scanToken,
        sku: item.sku,
      })),
  );

const labelLocationsQuery = () =>
  from(tables.stock_locations)
    .sortedBy("id")
    .pick("id", "kind", "name", "parentId", "path", "scanToken");

const kitMemberIds = async (rootId: number): Promise<number[]> => {
  const links = await readRows(allKitLinksQuery());
  const outgoing = groupToMap(
    (link: (typeof links)[number]) => link.parentItemId,
    (link) => link.accessoryItemId,
  )(links);
  return [
    rootId,
    ...sortedNumbers([
      ...reachableFrom(rootId, (id) => outgoing.get(id) ?? []),
    ]),
  ];
};

const loadLocationLabels = async (
  domain: string,
  target: { readonly id: number; readonly includeRelated: boolean } | null,
): Promise<StockLabel[] | null> => {
  const toLocationLabel = (
    loc: LabelRecordFields & { readonly kind: string; readonly path: string },
  ): StockLabel =>
    renderLabel(domain, "stock_location", loc.path, loc.kind, loc);
  if (target !== null && !target.includeRelated) {
    const found = await readOneRow(
      from(tables.stock_locations)
        .where({ id: target.id })
        .limit(1)
        .pick("id", "kind", "name", "path", "scanToken"),
    );
    return found === null ? null : [toLocationLabel(found)];
  }
  const locations = await readRows(labelLocationsQuery());
  const ordered = inTreeOrder(locations);
  if (target === null) return ordered.map(toLocationLabel);
  if (!ordered.some((loc) => loc.id === target.id)) return null;
  const subtree = locationSubtreeIds(locations, target.id);
  return ordered.filter((loc) => subtree.has(loc.id)).map(toLocationLabel);
};

/** Load labels for one validated label sheet query, or null when an explicit
 *  item or location id does not exist. */
const loadStockLabels = async (
  query: StockLabelQuery,
): Promise<StockLabel[] | null> => {
  const domain = getEffectiveDomain();
  if (query.source === "items") {
    const loaded = await queryFilteredStockItems(query.filters, {
      includeKitReadiness: query.filters.kitState !== null,
    });
    return loaded.items.map((item) =>
      renderLabel(
        domain,
        "stock_item",
        item.sku,
        requiredMapValue(loaded.locationPathById, item.locationId),
        item,
      ),
    );
  }
  if (query.source === "locations") return loadLocationLabels(domain, null);
  if (query.source === "location") return loadLocationLabels(domain, query);
  const targetIds = query.includeRelated
    ? await kitMemberIds(query.id)
    : [query.id];
  const rowsById = byId(await loadItemRowsWithPath(targetIds));
  if (!rowsById.has(query.id)) return null;
  return targetIds.map((id) => {
    const item = requiredMapValue(rowsById, id);
    return renderLabel(domain, "stock_item", item.sku, item.locationPath, item);
  });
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
