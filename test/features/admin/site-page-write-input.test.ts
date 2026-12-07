// The site-page wire body schemas' field refusals, tested directly so the
// JSON API suites keep the request path to themselves.
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  CreateSitePageBodySchema,
  UpdateSitePageBodySchema,
} from "#shared/admin-api-site-pages.ts";
import { parseApiBody } from "#shared/rest/crud-parsers.ts";

it("CreateSitePageBodySchema refuses a non-string slug with the field message", () => {
  expect(
    parseApiBody(CreateSitePageBodySchema, { name: "Visit", slug: 7 }),
  ).toEqual({
    error: "slug must be a string",
    ok: false,
  });
});

it("UpdateSitePageBodySchema refuses a non-integer parent with the field message", () => {
  for (const parent of ["1", 1.5]) {
    expect(parseApiBody(UpdateSitePageBodySchema, { parent })).toEqual({
      error: "parent must be a page id or null",
      ok: false,
    });
  }
});
