// effects: pure
/** Permanent QR scan URLs, scan input parsing, label presets, and label sheet
 *  query parsing shared by the HTML print sheet, scan redirect, and JSON API. */

import * as v from "valibot";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  parseStockItemFilters,
  type StockFilterError,
} from "#shared/stock/filter-parse.ts";
import type { StockItemFilterState } from "#shared/stock/filters.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { parseOrNull } from "#shared/validation/parse.ts";

/** Base path prefix shared by item and location QR scan URLs. */
export const STOCK_SCAN_PATH_PREFIX = "/admin/stock/scan/";

/** Strict base64url token shape for permanent 128-bit scan tokens. */
export const StockScanTokenSchema = v.pipe(
  v.string(),
  v.regex(/^[A-Za-z0-9_-]{8,64}$/),
);

const KIND_BY_SCAN_CODE: Readonly<Record<string, StockTargetKind>> =
  Object.fromEntries(
    (Object.keys(STOCK_TARGETS) as StockTargetKind[]).map((kind) => [
      STOCK_TARGETS[kind].scanCode,
      kind,
    ]),
  );

/** Relative authenticated path encoded into a stock QR code. */
export const stockScanPath = (kind: StockTargetKind, token: string): string =>
  `${STOCK_SCAN_PATH_PREFIX}${STOCK_TARGETS[kind].scanCode}/${token}`;

/** Full HTTPS scan URL encoded into a printed QR code. */
export const stockScanUrl = (
  domain: string,
  kind: StockTargetKind,
  token: string,
): string => `https://${domain}${stockScanPath(kind, token)}`;

/** Compact scan token form (`whi:<token>` or `whl:<token>`). */
export const stockCompactScanCode = (
  kind: StockTargetKind,
  token: string,
): string => `wh${STOCK_TARGETS[kind].scanCode}:${token}`;

/** Normalized meaning of one raw scanned or typed warehouse input. */
export type ParsedWarehouseScan =
  | {
      readonly kind: StockTargetKind;
      readonly match: "token";
      readonly token: string;
    }
  | { readonly match: "code"; readonly value: string };

const ScanPathPartsSchema = v.strictTuple([v.string(), StockScanTokenSchema]);

const matchScanPath = (pathname: string): ParsedWarehouseScan | null => {
  if (!pathname.startsWith(STOCK_SCAN_PATH_PREFIX)) return null;
  const parts = parseOrNull(
    ScanPathPartsSchema,
    pathname.slice(STOCK_SCAN_PATH_PREFIX.length).split("/"),
  );
  if (parts === null) return null;
  const kind = KIND_BY_SCAN_CODE[parts[0]];
  return kind === undefined ? null : { kind, match: "token", token: parts[1] };
};

const matchCompactToken = (trimmed: string): ParsedWarehouseScan | null => {
  const kind = KIND_BY_SCAN_CODE[trimmed.charAt(2).toLowerCase()];
  if (kind === undefined) return null;
  const token = parseOrNull(StockScanTokenSchema, trimmed.slice(4));
  return token === null ? null : { kind, match: "token", token };
};

/** Parse raw text from a QR camera, USB barcode scanner, or manual box.
 *  Accepts full scan URLs, relative scan paths, `whi:`/`whl:` tokens, or a
 *  plain SKU / location path. Rejects blank text and malformed scan URLs. */
export const parseWarehouseScanInput = (
  raw: string,
): ParsedWarehouseScan | null => {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return matchScanPath(new URL(trimmed).pathname);
    } catch {
      return null;
    }
  }
  if (trimmed.startsWith(STOCK_SCAN_PATH_PREFIX)) {
    return matchScanPath(trimmed.replace(/[?#].*$/, ""));
  }
  if (/^wh[a-z]:/i.test(trimmed)) return matchCompactToken(trimmed);
  return { match: "code", value: trimmed };
};

export const StockLabelPresetIdSchema = v.picklist([
  "thermal_50x25",
  "thermal_62x29",
  "a4_3x8",
]);
export type StockLabelPresetId = v.InferOutput<typeof StockLabelPresetIdSchema>;

export const DEFAULT_LABEL_PRESET: StockLabelPresetId = "a4_3x8";

/**
 * @unread-fields external-output: serialized into label sheet API JSON by
 * wireWarehouseLabels
 */
export type StockLabelPreset = {
  readonly columns: number;
  readonly heightMm: number;
  readonly id: StockLabelPresetId;
  readonly labelKey: string;
  readonly rows: number;
  readonly widthMm: number;
};

const labelPreset = (
  id: StockLabelPresetId,
  widthMm: number,
  heightMm: number,
  columns = 1,
  rows = 1,
): StockLabelPreset => ({
  columns,
  heightMm,
  id,
  labelKey: `stock.labels.preset.${id}`,
  rows,
  widthMm,
});

export const STOCK_LABEL_PRESETS: Readonly<
  Record<StockLabelPresetId, StockLabelPreset>
> = {
  a4_3x8: labelPreset("a4_3x8", 70, 37, 3, 8),
  thermal_50x25: labelPreset("thermal_50x25", 50, 25),
  thermal_62x29: labelPreset("thermal_62x29", 62, 29),
};

export const StockLabelSourceSchema = v.picklist([
  "item",
  "location",
  "items",
  "locations",
]);
type StockLabelSource = v.InferOutput<typeof StockLabelSourceSchema>;

/** Validated request for a printable stock label sheet or JSON label list. */
export type StockLabelQuery =
  | {
      readonly id: number;
      readonly includeRelated: boolean;
      readonly preset: StockLabelPresetId;
      readonly source: "item" | "location";
    }
  | {
      readonly filters: StockItemFilterState;
      readonly preset: StockLabelPresetId;
      readonly source: "items";
    }
  | { readonly preset: StockLabelPresetId; readonly source: "locations" };

/** Shared identity of one stock item or location carrying a permanent QR token. */
type StockScanIdentity = {
  readonly code: string;
  readonly id: number;
  readonly kind: StockTargetKind;
  readonly name: string;
  readonly scanToken: string;
  readonly scanUrl: string;
};

/**
 * One label rendered on a sheet or returned by the labels API.
 * @unread-fields external-output: serialized into label sheet API JSON by
 * wireWarehouseLabels
 */
export type StockLabel = StockScanIdentity & {
  readonly subtitle: string;
  readonly svg: string;
};

/**
 * One resolved warehouse item or location returned by a scan lookup.
 * @unread-fields external-output: serialized into scan lookup API JSON by
 * wireWarehouseScanResult
 */
export type ResolvedWarehouseScan = StockScanIdentity & {
  readonly path: string;
  readonly status: string;
};

const FlagSchema = v.picklist(["0", "1"]);

const readParam = <Value>(
  params: URLSearchParams,
  name: string,
  parse: (raw: string) => Value | null,
  message: string,
): Result<Value, string> => {
  const all = params.getAll(name);
  if (all.length > 1) return errorResult(`${name} must appear once`);
  const parsed = parse((all[0] ?? "").trim());
  return parsed === null ? errorResult(message) : okResult(parsed);
};

const readChoice = <Option extends string>(
  params: URLSearchParams,
  name: string,
  schema: v.PicklistSchema<readonly Option[], undefined>,
  fallback: Option,
): Result<Option, string> =>
  readParam(
    params,
    name,
    (raw) => (raw === "" ? fallback : parseOrNull(schema, raw)),
    `${name} must be one of: ${schema.options.join(", ")}`,
  );

/** Parse query params for `/admin/stock/labels` and `/api/admin/warehouse/labels`. */
export const parseStockLabelQuery = (
  params: URLSearchParams,
  options: { readonly attributesEnabled: boolean },
): Result<StockLabelQuery, string> => {
  const preset = readChoice(
    params,
    "preset",
    StockLabelPresetIdSchema,
    DEFAULT_LABEL_PRESET,
  );
  if (!preset.ok) return preset;
  const source = readChoice<StockLabelSource>(
    params,
    "source",
    StockLabelSourceSchema,
    "items",
  );
  if (!source.ok) return source;
  if (source.value === "locations") {
    return okResult({ preset: preset.value, source: "locations" });
  }
  if (source.value === "items") {
    const { errors, filters } = parseStockItemFilters(params, options);
    const first: StockFilterError | undefined = errors[0];
    return first !== undefined
      ? errorResult(first.message)
      : okResult({ filters, preset: preset.value, source: "items" });
  }
  const id = readParam(
    params,
    "id",
    (raw) => parseOrNull(PositiveIntSchema, raw),
    "id must be a positive whole number",
  );
  if (!id.ok) return id;
  const flagName = source.value === "item" ? "include_kit" : "include_children";
  const include = readChoice(params, flagName, FlagSchema, "0");
  return include.ok
    ? okResult({
        id: id.value,
        includeRelated: include.value !== "0",
        preset: preset.value,
        source: source.value,
      })
    : include;
};

/** Build a URL carrying `basePath` plus the given query params with `preset`. */
export const labelSheetPresetHref = (
  basePath: string,
  params: URLSearchParams,
  preset: StockLabelPresetId,
): string =>
  `${basePath}?${new URLSearchParams([
    ...Array.from(params).filter(([key]) => key !== "preset"),
    ["preset", preset],
  ]).toString()}`;
