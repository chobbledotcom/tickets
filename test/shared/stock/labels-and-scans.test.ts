import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { apiFaultText, pageFaultText } from "#shared/param-faults.ts";
import {
  DEFAULT_LABEL_PRESET,
  LABELS_PER_PAGE,
  labelPageCount,
  labelPagerSteps,
  labelSheetHref,
  labelsOnPage,
  parseStockLabelQuery,
  parseWarehouseScanInput,
  STOCK_LABEL_PRESETS,
  STOCK_LABEL_WORDS,
  stockScanUrl,
} from "#shared/stock/labels-and-scans.ts";
import { stockCompactScanCode } from "#shared/stock/targets.ts";

const parseQuery = (query: string, attributesEnabled = true) =>
  parseStockLabelQuery(new URLSearchParams(query), { attributesEnabled });

/** The code and the API sentence of a refused query, or null. */
const refusal = (query: string): [string, string] | null => {
  const parsed = parseQuery(query);
  return parsed.ok ? null : [parsed.error.code, apiFaultText(parsed.error)];
};

describe("warehouse QR scan input parser", () => {
  const token = "AbCdEfGh12345678_-90";

  it("builds scan URLs and compact codes for items and locations", () => {
    expect(stockScanUrl("tickets.example", "stock_item", token)).toBe(
      `https://tickets.example/admin/stock/scan/i/${token}`,
    );
    expect(stockScanUrl("tickets.example", "stock_location", token)).toBe(
      `https://tickets.example/admin/stock/scan/l/${token}`,
    );
    expect(stockCompactScanCode("stock_item", token)).toBe(`whi:${token}`);
    expect(stockCompactScanCode("stock_location", token)).toBe(`whl:${token}`);
  });

  it("parses full URLs, relative scan paths, compact prefixes, and plain codes", () => {
    expect(
      parseWarehouseScanInput(
        `https://tickets.example/admin/stock/scan/i/${token}?utm=1#top`,
      ),
    ).toEqual({ kind: "stock_item", match: "token", token });
    expect(
      parseWarehouseScanInput(
        `http://localhost:8000/admin/stock/scan/l/${token}`,
      ),
    ).toEqual({ kind: "stock_location", match: "token", token });
    expect(
      parseWarehouseScanInput(`/admin/stock/scan/i/${token}?foo=bar`),
    ).toEqual({ kind: "stock_item", match: "token", token });
    expect(parseWarehouseScanInput(`  whi:${token}  `)).toEqual({
      kind: "stock_item",
      match: "token",
      token,
    });
    expect(parseWarehouseScanInput(`WHL:${token}`)).toEqual({
      kind: "stock_location",
      match: "token",
      token,
    });
    expect(parseWarehouseScanInput("  TENT-01 ")).toEqual({
      match: "code",
      value: "TENT-01",
    });
    expect(parseWarehouseScanInput("WH1/A/R03")).toEqual({
      match: "code",
      value: "WH1/A/R03",
    });
  });

  it("accepts exact token length bounds (8..64) and rejects out-of-range, malformed, or prototype-named scan codes", () => {
    expect(parseWarehouseScanInput(`whi:${"a".repeat(8)}`)).toEqual({
      kind: "stock_item",
      match: "token",
      token: "a".repeat(8),
    });
    expect(parseWarehouseScanInput(`whl:${"b".repeat(64)}`)).toEqual({
      kind: "stock_location",
      match: "token",
      token: "b".repeat(64),
    });
    for (const invalid of [
      "",
      "   ",
      "https://[bad",
      "https://tickets.example/admin/stock/items/1",
      `https://tickets.example/admin/stock/scan/x/${token}`,
      `https://tickets.example/admin/stock/scan/constructor/${token}`,
      `/admin/stock/scan/toString/${token}`,
      `https://tickets.example/admin/stock/scan/i/${token}/extra`,
      `https://tickets.example/admin/stock/scan/i/${"a".repeat(7)}`,
      `https://tickets.example/admin/stock/scan/i/${"a".repeat(65)}`,
      "/admin/stock/scan/i/bad!token",
      "whi:",
      `whi:${"a".repeat(7)}`,
      `whi:${"a".repeat(65)}`,
      "whi:bad!token",
      `whx:${token}`,
    ]) {
      expect(parseWarehouseScanInput(invalid)).toBeNull();
    }
  });
});

describe("stock label sheet query parser", () => {
  it("defaults to filtered items and A4 3x8 preset", () => {
    const parsed = parseQuery("");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.source).toBe("items");
    expect(parsed.value.preset).toBe(DEFAULT_LABEL_PRESET);
    expect(STOCK_LABEL_PRESETS.a4_3x8).toMatchObject({
      columns: 3,
      heightMm: 37,
      rows: 8,
      widthMm: 70,
    });
  });

  it("parses item, location, locations, and filtered items sources", () => {
    expect(
      parseQuery("source=item&id=12&include_kit=1&preset=thermal_50x25"),
    ).toEqual({
      ok: true,
      value: {
        id: 12,
        includeRelated: true,
        page: 1,
        preset: "thermal_50x25",
        source: "item",
      },
    });
    expect(
      parseQuery(
        "source=location&id=7&include_children=1&preset=thermal_62x29",
      ),
    ).toEqual({
      ok: true,
      value: {
        id: 7,
        includeRelated: true,
        page: 1,
        preset: "thermal_62x29",
        source: "location",
      },
    });
    expect(parseQuery("source=item&id=1&include_kit=0")).toEqual({
      ok: true,
      value: {
        id: 1,
        includeRelated: false,
        page: 1,
        preset: "a4_3x8",
        source: "item",
      },
    });
    expect(parseQuery("source=location&id=7")).toEqual({
      ok: true,
      value: {
        id: 7,
        includeRelated: false,
        page: 1,
        preset: "a4_3x8",
        source: "location",
      },
    });
    expect(parseQuery("source=location&id=7&include_children=0")).toEqual({
      ok: true,
      value: {
        id: 7,
        includeRelated: false,
        page: 1,
        preset: "a4_3x8",
        source: "location",
      },
    });
    expect(parseQuery("source=locations")).toEqual({
      ok: true,
      value: { page: 1, preset: "a4_3x8", source: "locations" },
    });
    expect(parseQuery("status=available&q=tent")).toMatchObject({
      ok: true,
      value: {
        filters: { q: "tent", statuses: ["available"] },
        source: "items",
      },
    });
    expect(parseQuery("attribute_1=5", false)).toEqual({
      error: {
        apiRule: "filters need attributes turned on",
        code: "attributes_off",
        param: "attribute",
      },
      ok: false,
    });
  });

  it("names each refused parameter with a code and the API rule, and no sentence", () => {
    expect(refusal("source=item&id=0")).toEqual([
      "whole_number",
      "id must be a positive whole number",
    ]);
    expect(refusal("preset=letter")).toEqual([
      "choice",
      "preset must be one of: thermal_50x25, thermal_62x29, a4_3x8",
    ]);
    expect(refusal("preset=a4_3x8&preset=thermal_50x25")).toEqual([
      "repeated",
      "preset must appear once",
    ]);
    expect(refusal("source=other")).toEqual([
      "choice",
      "source must be one of: item, location, items, locations",
    ]);
    expect(refusal("source=item")).toEqual([
      "whole_number",
      "id must be a positive whole number",
    ]);
    expect(refusal("source=item&id=1&id=2")).toEqual([
      "repeated",
      "id must appear once",
    ]);
    expect(refusal("source=item&id=1&include_kit=yes")).toEqual([
      "choice",
      "include_kit must be one of: 0, 1",
    ]);
    expect(refusal("source=location&id=2&include_children=yes")).toEqual([
      "choice",
      "include_children must be one of: 0, 1",
    ]);
    expect(refusal("status=bogus")).toEqual([
      "choice",
      "status must be one of: available, reserved, checked_out, in_transit, maintenance, damaged, missing, retired",
    ]);
    for (const page of ["0", "-1", "1.5", "two"]) {
      expect(refusal(`source=locations&page=${page}`)).toEqual([
        "whole_number",
        "page must be a positive whole number",
      ]);
    }
    expect(Object.keys(parseQuery("preset=letter"))).toEqual(["error", "ok"]);
    const refused = parseQuery("preset=letter");
    expect(refused.ok ? [] : Object.keys(refused.error).toSorted()).toEqual([
      "apiRule",
      "code",
      "param",
    ]);
  });

  it("words every refused parameter for a person, without a query parameter name", () => {
    const words = (query: string): string => {
      const parsed = parseQuery(query);
      return parsed.ok ? "" : pageFaultText(STOCK_LABEL_WORDS)(parsed.error);
    };
    expect(words("preset=letter")).toBe(
      "Label size has a value that is not in the list. Choose one from the list.",
    );
    expect(words("source=item")).toBe(
      "Record number must be a whole number above 0.",
    );
    expect(words("source=locations&page=0")).toBe(
      "Page must be a whole number above 0.",
    );
    expect(words("page=1&page=2")).toBe(
      "Page was sent more than once. Choose one value.",
    );
    expect(words("location_id=abc")).toBe(
      "Location has a value that is not in the list. Choose one from the list.",
    );
    expect(words("max_weight_g=-1")).toBe(
      "Max weight (g) must be a whole number from 0 to 1000000000.",
    );
    expect(words("source=item&id=1&include_kit=yes")).toBe(
      "Kit has a value that is not in the list. Choose one from the list.",
    );
    expect(words("source=other")).toBe(
      "Labels to print has a value that is not in the list. Choose one from the list.",
    );
    expect(words("source=location&id=1&include_children=2")).toBe(
      "Inside locations has a value that is not in the list. Choose one from the list.",
    );
  });

  it("reads the page, and cuts a list of labels into pages of 480", () => {
    expect(LABELS_PER_PAGE).toBe(480);
    expect(parseQuery("source=locations&page=3")).toEqual({
      ok: true,
      value: { page: 3, preset: "a4_3x8", source: "locations" },
    });
    expect(parseQuery("source=locations&page=")).toEqual({
      ok: true,
      value: { page: 1, preset: "a4_3x8", source: "locations" },
    });
    const rows = Array.from({ length: 961 }, (_, index) => index);
    expect(labelsOnPage(rows, 1)).toEqual(rows.slice(0, 480));
    expect(labelsOnPage(rows, 2)).toEqual(rows.slice(480, 960));
    expect(labelsOnPage(rows, 3)).toEqual([960]);
    expect(labelsOnPage(rows, 4)).toEqual([]);
    expect(labelPagerSteps(1, 1)).toEqual([]);
    expect(labelPagerSteps(1, 3)).toEqual([
      { page: 1, rel: null },
      { page: 2, rel: "next" },
    ]);
    expect(labelPagerSteps(2, 3)).toEqual([
      { page: 1, rel: "prev" },
      { page: 2, rel: null },
      { page: 3, rel: "next" },
    ]);
    expect(labelPagerSteps(3, 3)).toEqual([
      { page: 2, rel: "prev" },
      { page: 3, rel: null },
    ]);
    expect(labelPagerSteps(9, 3)).toEqual([
      { page: 3, rel: "prev" },
      { page: 9, rel: null },
    ]);
    expect([0, 1, 480, 481, 960, 961].map(labelPageCount)).toEqual([
      1, 1, 1, 2, 2, 3,
    ]);
  });

  it("declares every printable label preset with its exact dimensions and copy key", () => {
    expect(DEFAULT_LABEL_PRESET).toBe("a4_3x8");
    expect(STOCK_LABEL_PRESETS).toEqual({
      a4_3x8: {
        columns: 3,
        heightMm: 37,
        id: "a4_3x8",
        labelKey: "stock.labels.preset.a4_3x8",
        rows: 8,
        widthMm: 70,
      },
      thermal_50x25: {
        columns: 1,
        heightMm: 25,
        id: "thermal_50x25",
        labelKey: "stock.labels.preset.thermal_50x25",
        rows: 1,
        widthMm: 50,
      },
      thermal_62x29: {
        columns: 1,
        heightMm: 29,
        id: "thermal_62x29",
        labelKey: "stock.labels.preset.thermal_62x29",
        rows: 1,
        widthMm: 62,
      },
    });
    expect(parseQuery("source=item&id=12")).toEqual({
      ok: true,
      value: {
        id: 12,
        includeRelated: false,
        page: 1,
        preset: "a4_3x8",
        source: "item",
      },
    });
  });

  it("changes one parameter of the sheet and keeps the others", () => {
    const params = new URLSearchParams(
      "source=item&id=5&preset=a4_3x8&include_kit=1&page=2",
    );
    expect(
      labelSheetHref("/admin/stock/labels", params, "preset", "thermal_62x29"),
    ).toBe(
      "/admin/stock/labels?source=item&id=5&include_kit=1&page=2&preset=thermal_62x29",
    );
    expect(labelSheetHref("/admin/stock/labels", params, "page", "3")).toBe(
      "/admin/stock/labels?source=item&id=5&preset=a4_3x8&include_kit=1&page=3",
    );
  });
});
