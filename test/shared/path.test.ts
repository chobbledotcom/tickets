import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { normalizePath } from "#shared/path.ts";

it("normalizes non-root paths without changing root", () => {
  expect([
    normalizePath(""),
    normalizePath("/"),
    normalizePath("///"),
    normalizePath("/scheduled"),
    normalizePath("/scheduled/"),
    normalizePath("/scheduled///"),
  ]).toEqual(["", "/", "/", "/scheduled", "/scheduled", "/scheduled"]);
});
