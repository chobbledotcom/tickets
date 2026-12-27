import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  ATTRIBUTE_SCOPES,
  ATTRIBUTE_TARGET_KINDS,
  AttributeScopeSchema,
  DEFAULT_ATTRIBUTE_SCOPE,
  kindsOfferedBy,
  scopesOffering,
} from "#features/attributes/target.ts";

describe("attribute targets", () => {
  it("names the kinds of record that can select an option", () => {
    expect(ATTRIBUTE_TARGET_KINDS).toEqual([
      "listing",
      "stock_item",
      "stock_location",
    ]);
  });

  it("names the scopes, and starts a new attribute on listings", () => {
    expect(ATTRIBUTE_SCOPES).toEqual(["listing", "stock", "location", "all"]);
    expect(DEFAULT_ATTRIBUTE_SCOPE).toBe("listing");
  });

  it("offers an attribute to a kind by its own scope and by the scope for everything", () => {
    expect(ATTRIBUTE_TARGET_KINDS.map(scopesOffering)).toEqual([
      ["listing", "all"],
      ["stock", "all"],
      ["location", "all"],
    ]);
  });

  it("lists the kinds that each scope offers an attribute to", () => {
    expect(ATTRIBUTE_SCOPES.map(kindsOfferedBy)).toEqual([
      ["listing"],
      ["stock_item"],
      ["stock_location"],
      ["listing", "stock_item", "stock_location"],
    ]);
  });

  it("rejects an unknown scope at the boundary schema", () => {
    expect(v.safeParse(AttributeScopeSchema, "warehouse").success).toBe(false);
  });

  it("agrees both ways round for every kind and scope", () => {
    for (const kind of ATTRIBUTE_TARGET_KINDS) {
      expect(
        ATTRIBUTE_SCOPES.filter((scope) =>
          kindsOfferedBy(scope).includes(kind),
        ),
      ).toEqual([...scopesOffering(kind)]);
    }
  });
});
