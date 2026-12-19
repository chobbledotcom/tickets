import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { apiFaultText } from "#shared/param-faults.ts";
import {
  parseStockItemFilters,
  type StockFilterError,
} from "#shared/stock/filter-parse.ts";
import { EMPTY_STOCK_FILTERS } from "#shared/stock/filters.ts";

const parse = (query: string, attributesEnabled = true) =>
  parseStockItemFilters(new URLSearchParams(query), { attributesEnabled });

/** Each fault as the API speaks it, beside its code and its parameter. */
const spoken = (errors: readonly StockFilterError[]) =>
  errors.map((error) => ({
    code: error.code,
    message: apiFaultText(error),
    param: error.param,
  }));

const messages = (query: string, attributesEnabled = true): string[] =>
  parse(query, attributesEnabled).errors.map(apiFaultText);

describe("stock item filter parser", () => {
  it("parses every valid parameter and puts the statuses in their fixed order", () => {
    const { errors, filters } = parse(
      "location_id=4&include_sublocations=0&listing_id=9&status=reserved,available&status=reserved&quantity=on_hand&item_kind=accessory&tracking_mode=bulk&kit_state=incomplete&measured=missing_dims&min_weight_g=100&max_weight_g=5000&q=%20cable%20&attribute_2=7&attribute_1=3",
    );
    expect(errors).toEqual([]);
    expect(filters).toEqual({
      attributes: new Map([
        [2, 7],
        [1, 3],
      ]),
      includeSublocations: false,
      itemKind: "accessory",
      kitState: "incomplete",
      listingId: 9,
      locationId: 4,
      maxWeightG: 5000,
      measured: "missing_dims",
      minWeightG: 100,
      q: "cable",
      quantity: "on_hand",
      statuses: ["available", "reserved"],
      trackingMode: "bulk",
    });
  });

  it("reads an empty query and empty values as no filter", () => {
    expect(parse("")).toEqual({ errors: [], filters: EMPTY_STOCK_FILTERS });
    expect(
      parse(
        "location_id=&include_sublocations=&status=&item_kind=&min_weight_g=%20&attribute_1=&q=",
      ),
    ).toEqual({ errors: [], filters: EMPTY_STOCK_FILTERS });
    expect(parse("include_sublocations=1").filters.includeSublocations).toBe(
      true,
    );
  });

  it("names each refused parameter with its code and its rule", () => {
    expect(
      spoken(
        parse(
          "location_id=0&include_sublocations=true&listing_id=abc&status=bogus&item_kind=other&tracking_mode=pile&kit_state=broken&measured=partial&min_weight_g=-1&max_weight_g=1.5",
        ).errors,
      ),
    ).toEqual([
      {
        code: "choice",
        message: "include_sublocations must be one of: 0, 1",
        param: "include_sublocations",
      },
      {
        code: "choice",
        message: "item_kind must be one of: primary, accessory",
        param: "item_kind",
      },
      {
        code: "choice",
        message:
          "kit_state must be one of: complete, incomplete, no_accessories, quantity_overflow",
        param: "kit_state",
      },
      {
        code: "choice",
        message: "listing_id must be a positive whole number",
        param: "listing_id",
      },
      {
        code: "choice",
        message: "location_id must be a positive whole number",
        param: "location_id",
      },
      {
        code: "weight",
        message: "max_weight_g must be a whole number from 0 to 1000000000",
        param: "max_weight_g",
      },
      {
        code: "choice",
        message:
          "measured must be one of: complete, missing_weight, missing_dims",
        param: "measured",
      },
      {
        code: "weight",
        message: "min_weight_g must be a whole number from 0 to 1000000000",
        param: "min_weight_g",
      },
      {
        code: "choice",
        message:
          "status must be one of: available, reserved, checked_out, in_transit, maintenance, damaged, missing, retired",
        param: "status",
      },
      {
        code: "choice",
        message: "tracking_mode must be one of: unit, bulk",
        param: "tracking_mode",
      },
    ]);
    expect(messages("status=available,bogus")).toEqual([
      "status must be one of: available, reserved, checked_out, in_transit, maintenance, damaged, missing, retired",
    ]);
  });

  it("accepts a weight at each end of its range and refuses one outside it", () => {
    expect(parse("min_weight_g=0&max_weight_g=1000000000")).toMatchObject({
      errors: [],
      filters: { maxWeightG: 1_000_000_000, minWeightG: 0 },
    });
    expect(messages("max_weight_g=1000000001")).toEqual([
      "max_weight_g must be a whole number from 0 to 1000000000",
    ]);
  });

  it("refuses a reversed weight range and accepts an equal one", () => {
    expect(spoken(parse("min_weight_g=500&max_weight_g=100").errors)).toEqual([
      {
        code: "range",
        message: "min_weight_g cannot be greater than max_weight_g",
        param: "min_weight_g",
      },
    ]);
    expect(messages("min_weight_g=500&max_weight_g=500")).toEqual([]);
    expect(messages("min_weight_g=500")).toEqual([]);
    expect(messages("max_weight_g=100")).toEqual([]);
  });

  it("refuses every malformed attribute filter and does not ignore one", () => {
    expect(messages("attribute_abc=1")).toEqual([
      "attribute_abc must name an attribute by its id",
    ]);
    expect(messages("attribute_-1=3&attribute_0=5&attribute_2=abc")).toEqual([
      "attribute_-1 must name an attribute by its id",
      "attribute_0 must name an attribute by its id",
      "attribute_2 must be a positive whole number",
    ]);
    expect(parse("attribute_2=abc&attribute_3=4").filters.attributes).toEqual(
      new Map([[3, 4]]),
    );
    expect(spoken(parse("attribute_1=5", false).errors)).toEqual([
      {
        code: "attributes_off",
        message: "attribute filters need attributes turned on",
        param: "attribute",
      },
    ]);
    expect(messages("attribute_1=", false)).toEqual([]);
    expect(messages("attribute_abc=")).toEqual([
      "attribute_abc must name an attribute by its id",
    ]);
    expect(messages("attribute_1=5&attribute_01=6")).toEqual([
      "attribute_01 must name an attribute by its id",
    ]);
    expect(messages("attribute_1=5&attribute_1=6", false)).toEqual([
      "attribute filters need attributes turned on",
    ]);
    expect(messages("attribute_1=abc&attribute_1=def")).toEqual([
      "attribute_1 must appear once",
    ]);
  });

  it("refuses a repeated single-value parameter and lets status repeat", () => {
    expect(
      spoken(
        parse("location_id=1&location_id=2&attribute_1=2&attribute_1=3").errors,
      ),
    ).toEqual([
      {
        code: "repeated",
        message: "location_id must appear once",
        param: "location_id",
      },
      {
        code: "repeated",
        message: "attribute_1 must appear once",
        param: "attribute_1",
      },
    ]);
    expect(messages("q=a&q=b")).toEqual(["q must appear once"]);
    expect(
      messages("status=available&status=reserved&other=1&other=2"),
    ).toEqual([]);
  });
});
