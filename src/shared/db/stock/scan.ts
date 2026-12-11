/**
 * Warehouse scan lookup by permanent QR scan token (blind index) or plain
 * SKU / location path. Shared by the HTML scan redirect routes, the JSON scan
 * API, and the upcoming warehouse scanner.
 */

import { pick } from "@std/collections";
import { hmacHash } from "#crypto/hashing.ts";
import { readBatch } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { isNullish } from "#fp";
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

/** Look up one stock item or location by its permanent QR scan token. */
export const findStockRecordByScanToken = async (
  kind: StockTargetKind,
  token: string,
): Promise<ResolvedWarehouseScan | null> => {
  const scanTokenIndex = await hmacHash(token);
  return kind === "stock_item"
    ? resolveItem(
        await recordsOf(tables.stock_items).findWhere({ scanTokenIndex }),
      )
    : resolveLocation(
        await recordsOf(tables.stock_locations).findWhere({ scanTokenIndex }),
      );
};

export type WarehouseScanLookup =
  | { readonly kind: "invalid" }
  | { readonly kind: "not_found" }
  | { readonly kind: "found"; readonly record: ResolvedWarehouseScan };

const findStockRecordByKey = async (
  value: string,
): Promise<ResolvedWarehouseScan | null> => {
  const keyIndex = await hmacHash(stockKeyText(value));
  const [items, locations] = await readBatch([
    from(tables.stock_items)
      .where({ skuIndex: keyIndex })
      .pick("id", "name", "scanToken", "sku", "status"),
    from(tables.stock_locations)
      .where({ pathIndex: keyIndex })
      .pick("id", "name", "path", "scanToken", "status"),
  ]);
  return resolveItem(items[0]) ?? resolveLocation(locations[0]);
};

/** Parse and resolve any warehouse scan input (URL, `whi:`/`whl:` token, SKU,
 *  or location path) against the database. */
export const resolveWarehouseScan = async (
  raw: string,
): Promise<WarehouseScanLookup> => {
  const parsed = parseWarehouseScanInput(raw);
  if (parsed === null) return { kind: "invalid" };
  const record =
    parsed.match === "token"
      ? await findStockRecordByScanToken(parsed.kind, parsed.token)
      : await findStockRecordByKey(parsed.value);
  return record === null ? { kind: "not_found" } : { kind: "found", record };
};
