import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  DEFAULT_SNAPSHOT,
  type ImportOptions,
  parseEtsyOptions,
} from "#scripts/importers/etsy/flags.ts";

const importOptions = (args: readonly string[]): ImportOptions => {
  const options = parseEtsyOptions(["import", ...args]);
  if (options.command !== "import") throw new Error("Not an import.");
  return options;
};

const refusal = (args: readonly string[]): string => {
  try {
    parseEtsyOptions(args);
    return "";
  } catch (error) {
    return String(error);
  }
};

/* jscpd:ignore-start -- static data, not code */
const REFUSALS: readonly (readonly [readonly string[], string])[] = [
  [["scrape"], "--shop"],
  [["scrape", "--shop", " \t "], "--shop needs the Etsy shop address."],
  [["other"], "import, prices, reviews, or scrape"],
  [["import", "--shop"], "Unknown argument"],
  [["import", "--snapshot"], "needs a value"],
  [["import", "--link", "1=2", "--link", "1=3"], "more than once"],
  [["import", "--link", "1"], "<etsy-id>"],
  [["import", "--link", " =2"], "non-empty Etsy id"],
  [["import", "--min-score", "2"], "0 to 1"],
  [["import", "--images=-1"], "whole number"],
  [["import", "--images=9007199254740992"], "safe whole number"],
  [["scrape", "--shop", "shop", "--max-items", "0"], "1 or more"],
  [["import", "--currency", "EURO"], "three-letter"],
  [["scrape", "--shop", "shop", "--country", "USA"], "two-letter"],
  [["prices", "--country", "USA"], "two-letter"],
  [["reviews", "--shop", "shop", "--max-reviews", "19"], "20 to 10000"],
];
/* jscpd:ignore-end */

describe("Etsy import flags", () => {
  test("reads the import defaults", () => {
    expect(importOptions([])).toEqual({
      command: "import",
      currency: null,
      fuzzy: true,
      imageLimit: 8,
      links: new Map(),
      minScore: 0.7,
      plan: false,
      snapshot: DEFAULT_SNAPSHOT,
    });
  });

  test("reads every import flag", () => {
    const options = importOptions([
      "--snapshot",
      "shop.json",
      "--plan",
      "--link",
      "111=9",
      "--link",
      "222=10",
      "--currency",
      "eur",
      "--min-score",
      "0.4",
      "--no-fuzzy",
      "--images",
      "0",
    ]);
    expect(options).toEqual({
      command: "import",
      currency: "EUR",
      fuzzy: false,
      imageLimit: 0,
      links: new Map([
        ["111", 9],
        ["222", 10],
      ]),
      minScore: 0.4,
      plan: true,
      snapshot: "shop.json",
    });
  });

  test("reads the scrape defaults and flags", () => {
    expect(
      parseEtsyOptions([
        "scrape",
        "--shop",
        "https://www.etsy.com/shop/example",
        "--out",
        "out.json",
        "--max-items",
        "20",
        "--country",
        "us",
        "--token-file",
        "token.txt",
      ]),
    ).toEqual({
      command: "scrape",
      country: "US",
      maxItems: 20,
      out: "out.json",
      shop: "https://www.etsy.com/shop/example",
      tokenFile: "token.txt",
    });
  });

  test("reads the price defaults and flags", () => {
    expect(parseEtsyOptions(["prices"])).toEqual({
      command: "prices",
      country: "GB",
      currency: null,
      plan: false,
      tokenFile: null,
    });
    expect(
      parseEtsyOptions([
        "prices",
        "--country",
        "us",
        "--currency",
        "eur",
        "--plan",
        "--token-file",
        "token.txt",
      ]),
    ).toEqual({
      command: "prices",
      country: "US",
      currency: "EUR",
      plan: true,
      tokenFile: "token.txt",
    });
  });

  test("reads the review defaults and flags", () => {
    expect(
      parseEtsyOptions([
        "reviews",
        "--shop",
        "https://www.etsy.com/shop/example",
        "--max-reviews",
        "20",
        "--plan",
        "--token-file",
        "token.txt",
      ]),
    ).toEqual({
      command: "reviews",
      maxReviews: 20,
      plan: true,
      shop: "https://www.etsy.com/shop/example",
      tokenFile: "token.txt",
    });
  });

  test("refuses bad commands and flags", () => {
    for (const [args, fragment] of REFUSALS) {
      expect(refusal(args)).toContain(fragment);
    }
  });
});
