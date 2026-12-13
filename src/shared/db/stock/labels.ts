/**
 * Load rendered QR labels for any print source: one item, one item with its
 * kit, one location, one location subtree, all locations, or filtered items.
 * Shared by the HTML print sheet and the JSON API.
 */

import { pick } from "@std/collections";
import { readOneRow, readRows } from "#db/read.ts";
import { among } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { allKitLinksQuery } from "#db/stock/accessories.ts";
import { listedStockItems, queryFilteredStockItems } from "#db/stock/query.ts";
import {
  byId,
  compact,
  fieldById,
  groupToMap,
  requiredMapValue,
  sortedNumbers,
  unique,
} from "#fp";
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
import type { StockLocationKind } from "#shared/stock/primitives.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";

type LabelRecordFields = {
  readonly id: number;
  readonly name: string;
  readonly scanToken: string;
};

const baseLabel = (
  domain: string,
  kind: StockTargetKind,
  code: string,
  row: LabelRecordFields,
) => {
  const scanUrl = stockScanUrl(domain, kind, row.scanToken);
  return {
    ...pick(row, ["id", "name", "scanToken"]),
    code,
    scanUrl,
    svg: generateQrSvg(scanUrl),
  };
};

const renderItemLabel = (
  domain: string,
  sku: string,
  locationPath: string,
  row: LabelRecordFields,
): StockLabel => ({
  ...baseLabel(domain, "stock_item", sku, row),
  kind: "stock_item",
  subtitle: locationPath,
});

const renderLocationLabel =
  (domain: string) =>
  (
    loc: LabelRecordFields & {
      readonly kind: StockLocationKind;
      readonly path: string;
    },
  ): StockLabel => ({
    ...baseLabel(domain, "stock_location", loc.path, loc),
    kind: "stock_location",
    subtitle: loc.kind,
  });

const LOCATION_LABEL_FIELDS = [
  "id",
  "kind",
  "name",
  "path",
  "scanToken",
] as const;

const loadItemRowsWithPath = (ids: readonly number[]) =>
  readRows(
    from(tables.stock_items, { location: {} })
      .where((item) => among(item.id, [...ids]))
      .select((item) => ({
        id: item.id,
        locationPath: item.location.path,
        name: item.name,
        scanToken: item.scanToken,
        sku: item.sku,
      })),
  );

const locationTreeQuery = () =>
  from(tables.stock_locations).sortedBy("id").pick("id", "parentId", "path");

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

/** Render rows in the order of `pageIds`, skipping any row deleted since the
 *  first read. */
const orderedLabelPage = <Row extends { readonly id: number }>(
  pageIds: readonly number[],
  rowsById: ReadonlyMap<number, Row>,
  toLabel: (row: Row) => StockLabel,
  total: number,
): LabelPage => ({
  labels: compact(pageIds.map((id) => rowsById.get(id))).map(toLabel),
  total,
});

/** The page of item labels in the order of `targetIds`. Only the items of
 *  the page are read, so only their scan tokens are opened. `mustExist`
 *  names an item that the request asks for by id. */
const itemLabelPage = async (
  domain: string,
  targetIds: readonly number[],
  page: number,
  mustExist: number,
): Promise<LabelPage | null> => {
  const pageIds = labelsOnPage(targetIds, page);
  const rowsById = byId(
    await loadItemRowsWithPath(unique([mustExist, ...pageIds])),
  );
  if (!rowsById.has(mustExist)) return null;
  return orderedLabelPage(
    pageIds,
    rowsById,
    (item) => renderItemLabel(domain, item.sku, item.locationPath, item),
    targetIds.length,
  );
};

const loadFilteredItemLabels = async (
  domain: string,
  query: Extract<StockLabelQuery, { readonly source: "items" }>,
): Promise<LabelPage> => {
  const loaded = await queryFilteredStockItems(query.filters, {
    columns: listedStockItems,
    includeKitReadiness: query.filters.kitState !== null,
    includeListMeta: false,
    includeSummary: false,
  });
  const pageItems = labelsOnPage(loaded.items, query.page);
  const tokensById = fieldById("scanToken")(
    await readRows(
      from(tables.stock_items)
        .where((item) =>
          among(
            item.id,
            pageItems.map((row) => row.id),
          ),
        )
        .pick("id", "scanToken"),
    ),
  );
  return {
    // An item deleted after the filter read has no token row and gets no label.
    labels: pageItems
      .filter((item) => tokensById.has(item.id))
      .map((item) =>
        renderItemLabel(
          domain,
          item.sku,
          requiredMapValue(loaded.locationPathById, item.locationId),
          {
            id: item.id,
            name: item.name,
            scanToken: requiredMapValue(tokensById, item.id),
          },
        ),
      ),
    total: loaded.items.length,
  };
};

const loadLocationLabels = async (
  domain: string,
  page: number,
  target: { readonly id: number; readonly includeRelated: boolean } | null,
): Promise<LabelPage | null> => {
  const toLabel = renderLocationLabel(domain);
  if (target !== null && !target.includeRelated) {
    const found = await readOneRow(
      from(tables.stock_locations)
        .where({ id: target.id })
        .limit(1)
        .pick(...LOCATION_LABEL_FIELDS),
    );
    return found === null
      ? null
      : { labels: labelsOnPage([found], page).map(toLabel), total: 1 };
  }
  const locations = await readRows(locationTreeQuery());
  const ordered = inTreeOrder(locations);
  const subtree =
    target === null ? null : locationSubtreeIds(locations)(target.id);
  const chosen =
    subtree === null ? ordered : ordered.filter((loc) => subtree.has(loc.id));
  const pageIds = labelsOnPage(chosen, page).map((loc) => loc.id);
  const fetchIds = target === null ? pageIds : unique([target.id, ...pageIds]);
  const rowsById = byId(
    await readRows(
      from(tables.stock_locations)
        .where((loc) => among(loc.id, fetchIds))
        .pick(...LOCATION_LABEL_FIELDS),
    ),
  );
  if (target !== null && !rowsById.has(target.id)) return null;
  return orderedLabelPage(pageIds, rowsById, toLabel, chosen.length);
};

/** Load one page of labels for a validated label sheet query, or null when
 *  an explicit item or location id does not exist. */
const loadStockLabels = async (
  query: StockLabelQuery,
): Promise<LabelPage | null> => {
  const domain = getEffectiveDomain();
  if (query.source === "items") return loadFilteredItemLabels(domain, query);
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
