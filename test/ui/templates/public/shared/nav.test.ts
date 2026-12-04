import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { Raw } from "#jsx/jsx-runtime.ts";
import { buildForest, buildNavModel } from "#shared/site-pages/core.ts";
import type { TargetMap } from "#shared/site-pages/types.ts";
import {
  PublicNav,
  type PublicNavProps,
  publicPage,
} from "#templates/public/shared.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  navEdge as edge,
  navKey,
  navPage as page,
} from "#test-utils/site-pages/nav-fixtures.ts";

// ---------------------------------------------------------------------------
// Pure render tests for the recursive public nav: feed plain NavModel fixtures
// (via the real core) and assert the emitted structure. The route tests cover
// page-current models; this covers the leaf-current shape the core supports
// (the deepest level carrying the active leaf), which terminates the desktop
// recursion at the last level.
// ---------------------------------------------------------------------------

/** A tree: page 1 (root) contains page 2; page 2 contains listing 7. */
const props = (live: boolean): PublicNavProps => {
  const forest = buildForest(
    [page(1), page(2)],
    [edge(1, "page", 2), edge(2, "listing", 7)],
  );
  const targets: TargetMap = new Map([
    [
      navKey("listing", 7),
      { href: "/ticket/leaf", label: "Leaf Listing", live },
    ],
  ]);
  return {
    groupLinks: [],
    groupMenuOpen: false,
    hasContact: false,
    hasNews: false,
    hasOrder: false,
    hasReviews: false,
    hasTerms: true,
    pages: buildNavModel(forest, targets, navKey("listing", 7)),
  };
};

describe("PublicNav (leaf-current render)", () => {
  test("marks the leaf active and terminates the nesting at its level", () => {
    const html = String(PublicNav(props(true)));
    // The whole chain renders: root subnav → page 2 → the active leaf link.
    assertStringIncludes(html, '<a class="active" href="/ticket/leaf">');
    // Nesting stops at the leaf level: exactly two desktop subnav levels
    // (page 1's children, page 2's children), each once more in mobile bars.
    expect((html.match(/admin-subnav/g) ?? []).length).toBe(2);
    // Mobile bars are named for each level's parent page.
    expectIncludesAll(html, ['aria-label="Page 1"', 'aria-label="Page 2"']);
    // The terms link renders in both the desktop and mobile root rows.
    expect((html.match(/href="\/terms"/g) ?? []).length).toBe(2);
  });

  test("a dead leaf renders as text even while active", () => {
    const html = String(PublicNav(props(false)));
    assertStringIncludes(html, "<span>Leaf Listing</span>");
    assert(!html.includes('href="/ticket/leaf"'));
  });

  test("offers the reviews link only while the page is on", () => {
    const shown = String(PublicNav({ ...props(true), hasReviews: true }));
    // The root row renders twice: once for desktop and once for mobile.
    expect((shown.match(/href="\/reviews"/g) ?? []).length).toBe(2);
    assert(!String(PublicNav(props(true))).includes('href="/reviews"'));
  });

  test("opens the Listings entry to its group links", () => {
    const html = String(
      PublicNav({
        ...props(true),
        groupLinks: [{ href: "/listings?group=weekend", label: "Weekend" }],
        groupMenuOpen: true,
      }),
    );

    // The root row renders twice, once for each viewport.
    expect((html.match(/public-nav-listings/g) ?? []).length).toBe(2);
    expect((html.match(/<details[^>]* open>/g) ?? []).length).toBe(2);
    expectIncludesAll(html, [
      "<summary>Listings</summary>",
      '<a href="/listings">All listings</a>',
      '<a href="/listings?group=weekend">Weekend</a>',
    ]);
  });

  test("keeps the plain Listings link when no group is shown", () => {
    const html = String(PublicNav(props(true)));

    assert(!html.includes("public-nav-listings"));
    assertStringIncludes(html, '<a href="/listings">Listings</a>');
  });

  test("stays a direct main child beside the public page layout", () => {
    const html = publicPage(
      "Example",
      "Website",
      props(true),
    )(Raw({ html: "<p>Page body</p>" }));

    expectIncludesAll(html, [
      '<h1>Website</h1><div class="admin-nav-group">',
      '</nav></div><div class="page-regions public-page"><p>Page body</p></div>',
    ]);
  });
});
