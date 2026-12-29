/**
 * The import matcher reads the app prefix declaration's loader entries: each
 * names the export it reads as a quoted string after the lazy-import thunk.
 * See `detectors.ts` for the matcher and `code-only.ts` for the pass that keeps
 * the clause through string blanking.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { isSymbolImported } from "#test/scripts/code-quality/export-usage.ts";

describe("loader clause names", () => {
  it("detects a routeFromModule entry by its quoted name", () => {
    expect(
      isSymbolImported(
        "routeFoo",
        'routeFromModule(() => import("#features/foo.ts"), "routeFoo"),',
      ),
    ).toBe(true);
  });

  it("detects both quoted handlers of a getPostRoute entry", () => {
    const content =
      'getPostRoute(\n  () => import("#features/foo.ts"),\n  "handleFooGet",\n  "handleFooPost",\n  "foo",\n),';
    expect(isSymbolImported("handleFooGet", content)).toBe(true);
    expect(isSymbolImported("handleFooPost", content)).toBe(true);
  });

  it("does not credit a getPostRoute path argument as a symbol", () => {
    expect(
      isSymbolImported(
        "foo",
        'getPostRoute(() => import("#features/x.ts"), "handleGet", "handlePost", "foo"),',
      ),
    ).toBe(false);
  });

  it("detects destructured exports in a routerFromModule entry", () => {
    const content =
      'routerFromModule(\n  () => import("#features/admin/api.ts"),\n  ({ adminApiRoutes }) => adminApiRoutes,\n),';
    expect(isSymbolImported("adminApiRoutes", content)).toBe(true);
  });
});
