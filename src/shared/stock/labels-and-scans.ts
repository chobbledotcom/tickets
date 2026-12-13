// effects: pure
/** Permanent QR scan URLs, scan input parsing, label presets, and label sheet
 *  query parsing shared by the HTML print sheet, scan redirect, and JSON API. */

import * as v from "valibot";
import { compact, requiredMapValue } from "#fp";
import {
  codedAs,
  type PageFaultWords,
  type ParamFault,
  paramSpec,
  picklistOr,
  readParam,
  requiredSingle,
  SingleTextParamSchema,
  singleOr,
} from "#shared/param-faults.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  POSITIVE_WHOLE_NUMBER_RULE,
  parseStockItemFilters,
  STOCK_FILTER_WORDS,
  type StockFilterErrorCode,
} from "#shared/stock/filter-parse.ts";
import type { StockItemFilterState } from "#shared/stock/filters.ts";
import type {
  StockItemStatus,
  StockLocationStatus,
} from "#shared/stock/machines.ts";
import type { StockLocationKind } from "#shared/stock/primitives.ts";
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

const StockScanCodeSchema = v.picklist([
  STOCK_TARGETS.stock_item.scanCode,
  STOCK_TARGETS.stock_location.scanCode,
]);
type StockScanCode = v.InferOutput<typeof StockScanCodeSchema>;

const KIND_BY_SCAN_CODE: ReadonlyMap<string, StockTargetKind> = new Map<
  StockScanCode,
  StockTargetKind
>([
  [STOCK_TARGETS.stock_item.scanCode, "stock_item"],
  [STOCK_TARGETS.stock_location.scanCode, "stock_location"],
]);

/** Relative authenticated path encoded into a stock QR code. */
const stockScanPath = (kind: StockTargetKind, token: string): string =>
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

const ScanPathPartsSchema = v.strictTuple([
  StockScanCodeSchema,
  StockScanTokenSchema,
]);

const matchScanPath = (pathname: string): ParsedWarehouseScan | null => {
  if (!pathname.startsWith(STOCK_SCAN_PATH_PREFIX)) return null;
  const parts = parseOrNull(
    ScanPathPartsSchema,
    pathname.slice(STOCK_SCAN_PATH_PREFIX.length).split("/"),
  );
  if (parts === null) return null;
  return {
    kind: requiredMapValue(KIND_BY_SCAN_CODE, parts[0]),
    match: "token",
    token: parts[1],
  };
};

const matchCompactToken = (trimmed: string): ParsedWarehouseScan | null => {
  const kind = KIND_BY_SCAN_CODE.get(trimmed.charAt(2).toLowerCase());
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

const StockLabelSourceSchema = v.picklist([
  "item",
  "location",
  "items",
  "locations",
]);

/** Query parameter that includes related records for each single-record source. */
export const RELATED_INCLUDE_PARAM: Readonly<
  Record<"item" | "location", "include_kit" | "include_children">
> = {
  item: "include_kit",
  location: "include_children",
};

/** Single-value query parameter spec for `GET /api/admin/warehouse/scan?q=`. */
export const WarehouseScanQuerySpec = paramSpec(
  SingleTextParamSchema,
  "must appear once",
);

/** The labels of one page of a sheet: 20 full A4 sheets of 24 labels. */
export const LABELS_PER_PAGE = 480;

/** The rows of one page. The first page is page 1. */
export const labelsOnPage = <Row>(rows: readonly Row[], page: number): Row[] =>
  rows.slice((page - 1) * LABELS_PER_PAGE, page * LABELS_PER_PAGE);

/** The count of pages for a count of labels. No label still makes one page. */
export const labelPageCount = (total: number): number =>
  Math.max(1, Math.ceil(total / LABELS_PER_PAGE));

type StockLabelSheet = {
  readonly page: number;
  readonly preset: StockLabelPresetId;
};

/** Validated request for a printable stock label sheet or JSON label list. */
export type StockLabelQuery = StockLabelSheet &
  (
    | {
        readonly id: number;
        readonly includeRelated: boolean;
        readonly source: "item" | "location";
      }
    | { readonly filters: StockItemFilterState; readonly source: "items" }
    | { readonly source: "locations" }
  );

/**
 * Shared identity of one stock item or location carrying a permanent QR token.
 * @unread-fields external-output: serialized into scan and label API JSON by
 * wireWarehouseScanResult and wireWarehouseLabels
 */
export type StockScanIdentity = {
  readonly code: string;
  readonly id: number;
  readonly name: string;
  readonly scanToken: string;
  readonly scanUrl: string;
};

/** One label rendered on a sheet or returned by the labels API. */
export type StockLabel = StockScanIdentity & {
  readonly svg: string;
} & (
    | { readonly kind: "stock_item"; readonly subtitle: string }
    | { readonly kind: "stock_location"; readonly subtitle: StockLocationKind }
  );

/**
 * One resolved warehouse item or location returned by a scan lookup.
 * @unread-fields external-output: serialized into scan lookup API JSON by
 * wireWarehouseScanResult
 */
export type ResolvedWarehouseScan = StockScanIdentity & {
  readonly path: string;
} & (
    | { readonly kind: "stock_item"; readonly status: StockItemStatus }
    | { readonly kind: "stock_location"; readonly status: StockLocationStatus }
  );

/** The kind of fault in one label sheet parameter. */
export type StockLabelFaultCode = StockFilterErrorCode | "whole_number";

/** One refused label sheet parameter. */
export type StockLabelFault = ParamFault<StockLabelFaultCode>;

/* jscpd:ignore-start -- static label parameter tables, not code */
/** The words of the label sheet for a refused parameter. The sheet reads the
 *  stock filters too, so it holds their words. */
export const STOCK_LABEL_WORDS: PageFaultWords<StockLabelFaultCode> = {
  ...STOCK_FILTER_WORDS,
  labelKeys: {
    ...STOCK_FILTER_WORDS.labelKeys,
    id: "stock.labels.param.id",
    include_children: "stock.labels.param.include_children",
    include_kit: "stock.labels.param.include_kit",
    page: "stock.labels.param.page",
    preset: "stock.labels.param.preset",
    source: "stock.labels.param.source",
  },
  messageKeys: {
    ...STOCK_FILTER_WORDS.messageKeys,
    whole_number: "stock.labels.error.whole_number",
  },
};
/* jscpd:ignore-end */

const asWholeNumber = codedAs("whole_number");
const PresetSpec = picklistOr(StockLabelPresetIdSchema, DEFAULT_LABEL_PRESET);
const SourceSpec = picklistOr(StockLabelSourceSchema, "items" as const);
const FlagSpec = picklistOr(v.picklist(["0", "1"]), "0" as const);
const IdSpec = asWholeNumber(
  requiredSingle(PositiveIntSchema, POSITIVE_WHOLE_NUMBER_RULE),
);
const PageSpec = asWholeNumber(
  singleOr(PositiveIntSchema, POSITIVE_WHOLE_NUMBER_RULE, 1),
);

/** Parse query params for `/admin/stock/labels` and `/api/admin/warehouse/labels`. */
export const parseStockLabelQuery = (
  params: URLSearchParams,
  options: { readonly attributesEnabled: boolean },
): Result<StockLabelQuery, StockLabelFault> => {
  const preset = readParam(params, "preset", PresetSpec);
  if (!preset.ok) return preset;
  const page = readParam(params, "page", PageSpec);
  if (!page.ok) return page;
  const source = readParam(params, "source", SourceSpec);
  if (!source.ok) return source;
  const sheet = { page: page.value, preset: preset.value };
  if (source.value === "locations") {
    return okResult({ ...sheet, source: "locations" });
  }
  if (source.value === "items") {
    const { errors, filters } = parseStockItemFilters(params, options);
    const [first] = errors;
    return first === undefined
      ? okResult({ ...sheet, filters, source: "items" })
      : errorResult(first);
  }
  const id = readParam(params, "id", IdSpec);
  if (!id.ok) return id;
  const include = readParam(
    params,
    RELATED_INCLUDE_PARAM[source.value],
    FlagSpec,
  );
  return include.ok
    ? okResult({
        ...sheet,
        id: id.value,
        includeRelated: include.value !== "0",
        source: source.value,
      })
    : include;
};

/** The URL of the same sheet with one parameter changed. */
export const labelSheetHref = (
  basePath: string,
  params: URLSearchParams,
  name: "page" | "preset",
  value: string,
): string =>
  `${basePath}?${new URLSearchParams([
    ...Array.from(params).filter(([key]) => key !== name),
    [name, value],
  ]).toString()}`;

/** One page of a label sheet, with the count of labels on every page. */
export type StockLabelPage = {
  readonly labels: readonly StockLabel[];
  readonly page: number;
  readonly pageCount: number;
  readonly preset: StockLabelPreset;
  readonly total: number;
};

/** One part of the pager of a sheet: a link to another page, or with no
 *  `rel` the words for this page. */
export type LabelPagerStep = {
  readonly page: number;
  readonly rel: "next" | "prev" | null;
};

/** The parts of the pager, in the order of the page. A sheet of one page has
 *  none. A page past the last one links back to the last page. */
export const labelPagerSteps = (
  page: number,
  pageCount: number,
): LabelPagerStep[] =>
  page === 1 && pageCount === 1
    ? []
    : compact<LabelPagerStep>([
        page > 1 ? { page: Math.min(page - 1, pageCount), rel: "prev" } : null,
        { page, rel: null },
        page < pageCount ? { page: page + 1, rel: "next" } : null,
      ]);
