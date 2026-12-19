/**
 * Warehouse scan lookup by permanent QR scan token (blind index) or plain
 * SKU / location path. Shared by the HTML scan redirect routes, the JSON scan
 * API, and the upcoming warehouse scanner.
 */

import { pick } from "@std/collections/pick";
import { hmacHash } from "#crypto/hashing.ts";
import type { BlindIndex } from "#crypto/sealed.ts";
import { readBatch, readOneRow } from "#db/read.ts";
import { type Expr, equal, notEqual } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type TableHandle, tables } from "#db/select/tables.ts";
import { stockHeld } from "#db/stock/attribute-snapshot.ts";
import { compact, isNullish } from "#fp";
import { getEffectiveDomain } from "#shared/config.ts";
import { locationPathKey } from "#shared/stock/hierarchy.ts";
import { effectiveStockStatus } from "#shared/stock/holds.ts";
import {
  parseWarehouseScanInput,
  type ResolvedWarehouseScan,
  type StockScanIdentity,
  stockScanUrl,
} from "#shared/stock/labels-and-scans.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";

const BLANK_SCAN_TOKEN_INDEX = "" as BlindIndex;

type StockScanNode = Node<"stock_items"> | Node<"stock_locations">;

type ScanRow<Kind extends StockTargetKind> = Omit<
  StockScanIdentity,
  "scanUrl"
> & {
  readonly held: boolean | 0;
  readonly status: Extract<
    ResolvedWarehouseScan,
    { readonly kind: Kind }
  >["status"];
};

const toResolvedScan =
  <Kind extends StockTargetKind>(kind: Kind) =>
  (row: ScanRow<Kind> | null | undefined): ResolvedWarehouseScan | null =>
    isNullish(row)
      ? null
      : ({
          ...pick(row, ["code", "id", "name", "scanToken"]),
          kind,
          path: `${STOCK_TARGETS[kind].basePath}/${row.id}`,
          scanUrl: stockScanUrl(getEffectiveDomain(), kind, row.scanToken),
          status: effectiveStockStatus(row.status, Boolean(row.held)),
        } as ResolvedWarehouseScan);

const scanRowSelection =
  <Name extends "stock_items" | "stock_locations">(
    kind: StockTargetKind,
    codeOf: (row: Node<Name>) => Expr<string>,
  ) =>
  (row: Node<Name>) => {
    const common = row as StockScanNode;
    return {
      code: codeOf(row),
      held: stockHeld(kind, common.id),
      id: common.id,
      name: common.name,
      scanToken: common.scanToken,
      status: common.status,
    };
  };

/** Partial-index predicate matching `WHERE scan_token_index <> ''` so SQLite
 *  proves `idx_stock_*_scan_token` applies to parameterized lookups. */
const tokenMatch =
  <Row extends { readonly scanTokenIndex: Parameters<typeof equal>[0] }>(
    scanTokenIndex: BlindIndex,
  ) =>
  (row: Row) => [
    equal(row.scanTokenIndex, scanTokenIndex),
    notEqual(row.scanTokenIndex, BLANK_SCAN_TOKEN_INDEX),
  ];

const tokenScanner = <
  Kind extends StockTargetKind,
  Name extends "stock_items" | "stock_locations",
>(
  kind: Kind,
  table: TableHandle<Name>,
  codeOf: (row: Node<Name>) => Expr<string>,
) => {
  const match = (scanTokenIndex: BlindIndex) =>
    from(table)
      .where((row) => tokenMatch(scanTokenIndex)(row as StockScanNode))
      .limit(1);
  return {
    findId: async (scanTokenIndex: BlindIndex): Promise<number | null> =>
      (
        await readOneRow(
          match(scanTokenIndex).select((row) => ({
            id: (row as StockScanNode).id,
          })),
        )
      )?.id ?? null,
    findRecord: async (
      scanTokenIndex: BlindIndex,
    ): Promise<ResolvedWarehouseScan | null> =>
      toResolvedScan(kind)(
        (await readOneRow(
          match(scanTokenIndex).select(scanRowSelection(kind, codeOf)),
        )) as ScanRow<Kind> | null,
      ),
  };
};

const SCAN_BY_TOKEN: Readonly<
  Record<
    StockTargetKind,
    {
      readonly findId: (scanTokenIndex: BlindIndex) => Promise<number | null>;
      readonly findRecord: (
        scanTokenIndex: BlindIndex,
      ) => Promise<ResolvedWarehouseScan | null>;
    }
  >
> = {
  stock_item: tokenScanner("stock_item", tables.stock_items, (row) => row.sku),
  stock_location: tokenScanner(
    "stock_location",
    tables.stock_locations,
    (row) => row.path,
  ),
};

/** Look up only the numeric id of a stock item or location by permanent scan
 *  token so redirect routes avoid decrypting any sealed columns. */
export const findStockIdByScanToken = async (
  kind: StockTargetKind,
  token: string,
): Promise<number | null> => SCAN_BY_TOKEN[kind].findId(await hmacHash(token));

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
  const [skuIndex, pathIndex] = await Promise.all([
    hmacHash(stockKeyText(value)),
    hmacHash(locationPathKey(value)),
  ]);
  const [items, locations] = await readBatch([
    from(tables.stock_items)
      .where({ skuIndex })
      .limit(1)
      .select(scanRowSelection("stock_item", (row) => row.sku)),
    from(tables.stock_locations)
      .where({ pathIndex })
      .limit(1)
      .select(scanRowSelection("stock_location", (row) => row.path)),
  ]);
  return compact([
    toResolvedScan("stock_item")(items[0] as ScanRow<"stock_item"> | undefined),
    toResolvedScan("stock_location")(
      locations[0] as ScanRow<"stock_location"> | undefined,
    ),
  ]);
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
      ? compact([
          await SCAN_BY_TOKEN[parsed.kind].findRecord(
            await hmacHash(parsed.token),
          ),
        ])
      : await findStockRecordsByKey(parsed.value);
  const [record, ...others] = records;
  if (record === undefined) return { kind: "not_found" };
  return others.length === 0
    ? { kind: "found", record }
    : { kind: "ambiguous", records };
};
