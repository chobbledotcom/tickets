import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  commaParts,
  nonBlankLines,
  splitParts,
  splitPrefixedPair,
} from "#shared/split.ts";

describe("splitParts", () => {
  it("keeps surrounding spaces by default", () => {
    expect(splitParts(",")(" a ,, b ")).toEqual([" a ", " b "]);
  });
});

describe("commaParts", () => {
  it("trims parts and drops empty ones", () => {
    expect(commaParts("a, b ,,  , c")).toEqual(["a", "b", "c"]);
  });
  it("returns an empty array for a blank string", () => {
    expect(commaParts("   ")).toEqual([]);
  });
  it("keeps a single part", () => {
    expect(commaParts("Monday")).toEqual(["Monday"]);
  });
});

describe("nonBlankLines", () => {
  it("splits on newlines, dropping blank lines", () => {
    expect(nonBlankLines("first\n  \r\n second \nthird")).toEqual([
      "first",
      "second",
      "third",
    ]);
  });
});

describe("splitPrefixedPair", () => {
  it("strips the prefix and splits on the first separator", () => {
    expect(splitPrefixedPair("pfx12_34", "pfx", "_")).toEqual(["12", "34"]);
    expect(splitPrefixedPair("tok.a.b.c", "tok.", ".")).toEqual(["a", "b.c"]);
  });

  it("returns null when the prefix, separator, or either side is missing", () => {
    expect(splitPrefixedPair("other1_2", "pfx", "_")).toBeNull();
    expect(splitPrefixedPair("pfx12", "pfx", "_")).toBeNull();
    expect(splitPrefixedPair("pfx_2", "pfx", "_")).toBeNull();
    expect(splitPrefixedPair("pfx1_", "pfx", "_")).toBeNull();
  });
});
