import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  DEFAULT_LABEL_PRESET,
  labelSheetPresetHref,
  parseStockLabelQuery,
  parseWarehouseScanInput,
  STOCK_LABEL_PRESETS,
  stockCompactScanCode,
  stockScanPath,
  stockScanUrl,
} from "#shared/stock/labels-and-scans.ts";

const parseQuery = (query: string, attributesEnabled = true) =>
  parseStockLabelQuery(new URLSearchParams(query), { attributesEnabled });

describe("warehouse QR scan input parser", () => {
  const token = "AbCdEfGh12345678_-90";

  it("builds scan paths, URLs, and compact codes for items and locations", () => {
    expect(stockScanPath("stock_item", token)).toBe(
      `/admin/stock/scan/i/${token}`,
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

  it("rejects blank strings and malformed scan URLs or compact prefixes", () => {
    for (const invalid of [
      "",
      "   ",
      "https://[bad",
      "https://tickets.example/admin/stock/items/1",
      `https://tickets.example/admin/stock/scan/x/${token}`,
      `https://tickets.example/admin/stock/scan/i/${token}/extra`,
      "https://tickets.example/admin/stock/scan/i/short",
      "/admin/stock/scan/i/bad!token",
      "whi:",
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
        preset: "thermal_62x29",
        source: "location",
      },
    });
    expect(parseQuery("source=locations")).toEqual({
      ok: true,
      value: { preset: "a4_3x8", source: "locations" },
    });
    const filtered = parseQuery("status=available&q=tent");
    expect(filtered.ok).toBe(true);
    if (filtered.ok && filtered.value.source === "items") {
      expect(filtered.value.filters.statuses).toEqual(["available"]);
      expect(filtered.value.filters.q).toBe("tent");
    }
  });

  it("rejects invalid or repeated presets, sources, ids, flags, and filters", () => {
    expect(parseQuery("preset=letter")).toEqual({
      error: "preset must be one of: thermal_50x25, thermal_62x29, a4_3x8",
      ok: false,
    });
    expect(parseQuery("preset=a4_3x8&preset=thermal_50x25")).toEqual({
      error: "preset must appear once",
      ok: false,
    });
    expect(parseQuery("source=other")).toEqual({
      error: "source must be one of: item, location, items, locations",
      ok: false,
    });
    expect(parseQuery("source=item")).toEqual({
      error: "id must be a positive whole number",
      ok: false,
    });
    expect(parseQuery("source=item&id=1&id=2")).toEqual({
      error: "id must appear once",
      ok: false,
    });
    expect(parseQuery("source=item&id=1&include_kit=yes")).toEqual({
      error: "include_kit must be one of: 0, 1",
      ok: false,
    });
    expect(parseQuery("source=location&id=2&include_children=yes")).toEqual({
      error: "include_children must be one of: 0, 1",
      ok: false,
    });
    expect(parseQuery("status=bogus")).toEqual({
      error:
        "status must be one of: available, reserved, checked_out, in_transit, maintenance, damaged, missing, retired",
      ok: false,
    });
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
        preset: "a4_3x8",
        source: "item",
      },
    });
  });

  it("switches presets while preserving existing query parameters", () => {
    expect(
      labelSheetPresetHref(
        "/admin/stock/labels",
        new URLSearchParams("source=item&id=5&preset=a4_3x8&include_kit=1"),
        "thermal_62x29",
      ),
    ).toBe(
      "/admin/stock/labels?source=item&id=5&include_kit=1&preset=thermal_62x29",
    );
  });
});
