/**
 * Warehouse scan lookup by permanent QR scan token (blind index) or plain
 * SKU / location path. Shared by the HTML scan redirect routes, the JSON scan
 * API, and the upcoming warehouse scanner.
 */

import { pick } from "@std/collections";
import { hmacHash } from "#crypto/hashing.ts";
import { readBatch, readOneRow } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import type { Node, Where } from "#db/select/shape.ts";
import { type TableHandle, tables } from "#db/select/tables.ts";
import { compact, isNullish } from "#fp";
import { getEffectiveDomain } from "#shared/config.ts";
import {
  parseWarehouseScanInput,
  type ResolvedWarehouseScan,
  stockScanUrl,
} from "#shared/stock/labels-and-scans.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";

type ScanRecordFields = {
  readonly id: number;
  readonly name: string;
  readonly scanToken: string;
  readonly status: string;
};

const toResolved = (
  kind: StockTargetKind,
  code: string,
  row: ScanRecordFields,
): ResolvedWarehouseScan => ({
  ...pick(row, ["id", "name", "scanToken", "status"]),
  code,
  kind,
  path: `${STOCK_TARGETS[kind].basePath}/${row.id}`,
  scanUrl: stockScanUrl(getEffectiveDomain(), kind, row.scanToken),
});

const resolveAs =
  <CodeKey extends "path" | "sku">(kind: StockTargetKind, codeKey: CodeKey) =>
  (
    row: (ScanRecordFields & Record<CodeKey, string>) | null | undefined,
  ): ResolvedWarehouseScan | null =>
    isNullish(row) ? null : toResolved(kind, row[codeKey], row);

const resolveItem = resolveAs("stock_item", "sku");
const resolveLocation = resolveAs("stock_location", "path");

const oneFrom =
  <Name extends "stock_items" | "stock_locations">(table: TableHandle<Name>) =>
  (where: Where<Node<Name>>) =>
    from(table).where(where).limit(1);

const oneItem = oneFrom(tables.stock_items);
const oneLocation = oneFrom(tables.stock_locations);

const ITEM_SCAN_FIELDS = ["id", "name", "scanToken", "sku", "status"] as const;
const LOCATION_SCAN_FIELDS = [
  "id",
  "name",
  "path",
  "scanToken",
  "status",
] as const;

/** Look up only the numeric id of a stock item or location by permanent scan
 *  token so redirect routes avoid decrypting any sealed columns. */
export const findStockIdByScanToken = async (
  kind: StockTargetKind,
  token: string,
): Promise<number | null> => {
  const scanTokenIndex = await hmacHash(token);
  const query =
    kind === "stock_item"
      ? oneItem({ scanTokenIndex }).pick("id")
      : oneLocation({ scanTokenIndex }).pick("id");
  return (await readOneRow(query))?.id ?? null;
};

const findStockRecordByScanToken = async (
  kind: StockTargetKind,
  token: string,
): Promise<ResolvedWarehouseScan | null> => {
  const scanTokenIndex = await hmacHash(token);
  return kind === "stock_item"
    ? resolveItem(
        await readOneRow(oneItem({ scanTokenIndex }).pick(...ITEM_SCAN_FIELDS)),
      )
    : resolveLocation(
        await readOneRow(
          oneLocation({ scanTokenIndex }).pick(...LOCATION_SCAN_FIELDS),
        ),
      );
};

/** The answer to one scan. `ambiguous` holds the item and the location that
 *  share one plain code. The caller must choose: the lookup never picks. */
export type WarehouseScanLookup =
  | { readonly kind: "invalid" }
  | { readonly kind: "not_found" }
  | { readonly kind: "found"; readonly record: ResolvedWarehouseScan }
  | {
      readonly kind: "ambiguous";
      readonly records: readonly ResolvedWarehouseScan[];
    };

/** The item with this SKU and the location with this path. A plain code can
 *  name one of each. */
const findStockRecordsByKey = async (
  value: string,
): Promise<ResolvedWarehouseScan[]> => {
  const keyIndex = await hmacHash(stockKeyText(value));
  const [items, locations] = await readBatch([
    oneItem({ skuIndex: keyIndex }).pick(...ITEM_SCAN_FIELDS),
    oneLocation({ pathIndex: keyIndex }).pick(...LOCATION_SCAN_FIELDS),
  ]);
  return compact([resolveItem(items[0]), resolveLocation(locations[0])]);
};

/** Parse and resolve any warehouse scan input (URL, `whi:`/`whl:` token, SKU,
 *  or location path) against the database. */
export const resolveWarehouseScan = async (
  raw: string,
): Promise<WarehouseScanLookup> => {
  const parsed = parseWarehouseScanInput(raw);
  if (parsed === null) return { kind: "invalid" };
  const records =
    parsed.match === "token"
      ? compact([await findStockRecordByScanToken(parsed.kind, parsed.token)])
      : await findStockRecordsByKey(parsed.value);
  const [record, ...others] = records;
  if (record === undefined) return { kind: "not_found" };
  return others.length === 0
    ? { kind: "found", record }
    : { kind: "ambiguous", records };
};
