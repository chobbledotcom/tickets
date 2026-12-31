import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  ListingsPageBodySchema,
  SitePageRowSchema,
} from "#features/site-pages/api-schema.ts";

const firstIssueMessage = (schema: v.GenericSchema, input: unknown): string => {
  const result = v.safeParse(schema, input);
  if (result.success) throw new Error("Expected schema to reject input");
  return result.issues[0].message;
};

describe("admin API site pages schemas", () => {
  it("names valid listing_mode and public_listings_mode choices on refusal", () => {
    expect(
      firstIssueMessage(ListingsPageBodySchema, { listing_mode: "cards" }),
    ).toBe("listing_mode must be text or image");
    expect(
      firstIssueMessage(ListingsPageBodySchema, {
        public_listings_mode: "grid",
      }),
    ).toBe(
      "public_listings_mode must be default, submenu, categories, or hidden",
    );
  });

  it("names the parent constraint when a row carries a non-numeric parent", () => {
    expect(
      firstIssueMessage(SitePageRowSchema, {
        name: "About",
        parent: "not-a-number",
        slug: "about",
      }),
    ).toBe("parent must be a page id or null");
  });
});
