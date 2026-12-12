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
import { listedStockItems, queryFilteredStockItems } from "#db/stock/query.ts";
import { byId, compact, groupToMap, sortedNumbers, unique } from "#fp";
import { getEffectiveDomain } from "#shared/config.ts";
import { reachableFrom } from "#shared/graph.ts";
import { generateQrSvg } from "#shared/qr.ts";
import { okResult, type Result } from "#shared/result.ts";
import { inTreeOrder, locationSubtreeIds } from "#shared/stock/hierarchy.ts";
import {
  labelPageCount,
  labelsOnPage,
  parseStockLabelQuery,
  STOCK_LABEL_PRESETS,
  type StockLabel,
  type StockLabelFault,
  type StockLabelPage,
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

/** The labels of one page, and the count of labels on every page. */
type LabelPage = {
  readonly labels: StockLabel[];
  readonly total: number;
};

/** The page of item labels in the order of `targetIds`. Only the items of
 *  the page are read, so only their scan tokens are opened. `mustExist`
 *  names an item that the request asks for by id. */
const itemLabelPage = async (
  domain: string,
  targetIds: readonly number[],
  page: number,
  mustExist: number | null,
): Promise<LabelPage | null> => {
  const pageIds = labelsOnPage(targetIds, page);
  const rowsById = byId(
    await loadItemRowsWithPath(
      mustExist === null ? pageIds : unique([mustExist, ...pageIds]),
    ),
  );
  if (mustExist !== null && !rowsById.has(mustExist)) return null;
  return {
    // An item deleted after the first read has no row and gets no label.
    labels: compact(pageIds.map((id) => rowsById.get(id))).map((item) =>
      renderLabel(domain, "stock_item", item.sku, item.locationPath, item),
    ),
    total: targetIds.length,
  };
};

const loadLocationLabels = async (
  domain: string,
  page: number,
  target: { readonly id: number; readonly includeRelated: boolean } | null,
): Promise<LabelPage | null> => {
  const pageOf = (
    chosen: readonly (LabelRecordFields & {
      readonly kind: string;
      readonly path: string;
    })[],
  ): LabelPage => ({
    labels: labelsOnPage(chosen, page).map((loc) =>
      renderLabel(domain, "stock_location", loc.path, loc.kind, loc),
    ),
    total: chosen.length,
  });
  if (target !== null && !target.includeRelated) {
    const found = await readOneRow(
      from(tables.stock_locations)
        .where({ id: target.id })
        .limit(1)
        .pick("id", "kind", "name", "path", "scanToken"),
    );
    return found === null ? null : pageOf([found]);
  }
  const locations = await readRows(labelLocationsQuery());
  const ordered = inTreeOrder(locations);
  if (target === null) return pageOf(ordered);
  if (!ordered.some((loc) => loc.id === target.id)) return null;
  const subtree = locationSubtreeIds(locations)(target.id);
  return pageOf(ordered.filter((loc) => subtree.has(loc.id)));
};

/** Load one page of labels for a validated label sheet query, or null when
 *  an explicit item or location id does not exist. */
const loadStockLabels = async (
  query: StockLabelQuery,
): Promise<LabelPage | null> => {
  const domain = getEffectiveDomain();
  if (query.source === "items") {
    const loaded = await queryFilteredStockItems(query.filters, {
      columns: listedStockItems,
      includeKitReadiness: query.filters.kitState !== null,
    });
    return itemLabelPage(
      domain,
      loaded.items.map((item) => item.id),
      query.page,
      null,
    );
  }
  if (query.source === "locations") {
    return loadLocationLabels(domain, query.page, null);
  }
  if (query.source === "location") {
    return loadLocationLabels(domain, query.page, query);
  }
  return itemLabelPage(
    domain,
    query.includeRelated ? await kitMemberIds(query.id) : [query.id],
    query.page,
    query.id,
  );
};

/** Parse label query parameters with the site's Attributes flag and load labels. */
export const loadStockLabelsForParams = async (
  params: URLSearchParams,
): Promise<Result<StockLabelPage | null, StockLabelFault>> => {
  const parsed = parseStockLabelQuery(params, {
    attributesEnabled: settingsRead.features.attributes,
  });
  if (!parsed.ok) return parsed;
  const loaded = await loadStockLabels(parsed.value);
  return okResult(
    loaded === null
      ? null
      : {
          ...loaded,
          page: parsed.value.page,
          pageCount: labelPageCount(loaded.total),
          preset: STOCK_LABEL_PRESETS[parsed.value.preset],
        },
  );
};
