/** The admin listings index page (`/admin/listings`): the shell every role
 * opens it through, the staff and editor table variants, the deactivated and
 * multi-booking sections, and the role-gated export and guide links. */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { adminListingsPage } from "#features/dashboard/templates.tsx";
import { ensureAdminSurface } from "#shared/admin-surface/context.ts";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testListingWithCount } from "#test-utils/factories.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

describe("adminListingsPage", () => {
  beforeAll(setupAdminPageTest);

  it("renders active listings first and deactivated listings second", () => {
    const active = testListingWithCount({
      active: true,
      id: 1,
      name: "Active Show",
    });
    const inactive = testListingWithCount({
      active: false,
      id: 2,
      name: "Old Show",
    });
    const html = withOwnerRole(() => adminListingsPage([active, inactive]));
    expectIncludesAll(html, [
      'class="active" href="/admin/listings"',
      "Active Show",
      "Deactivated",
      "Old Show",
    ]);
    expect(html.indexOf("Active Show")).toBeLessThan(html.indexOf("Old Show"));
    // The Listings section sub-nav offers the catalog import entry point.
    assertStringIncludes(html, 'href="/admin/catalog/import"');
  });

  it("omits the deactivated heading when every listing is active", () => {
    const html = withOwnerRole(() =>
      adminListingsPage([
        testListingWithCount({ active: true, name: "Active Show" }),
      ]),
    );
    assert(!html.includes("Deactivated"));
  });

  it("links to the listings CSV export", () => {
    const html = withOwnerRole(() =>
      adminListingsPage([testListingWithCount({ name: "Active Show" })]),
    );
    expectIncludesAll(html, [
      'class="table-actions"',
      'href="/admin/listings/csv"',
      "Export CSV",
    ]);
  });

  const populated = [
    testListingWithCount({ attendeeCount: 25, id: 1, name: "Active Show" }),
    testListingWithCount({ attendeeCount: 7, id: 3, name: "Third" }),
    testListingWithCount({ active: false, id: 2, name: "Old Show" }),
  ];
  it("renders the complete owner page: shell, staff table, sections, CSV, footer", async () => {
    await withRequestContext(() => {
      const html = withOwnerRole(() => adminListingsPage(populated));

      expectIncludesAll(html, [
        "<title>Listings</title>",
        'class="page-regions admin-page"',
        '<a class="active" href="/admin/listings">',
        "<th>Revenue</th>",
        '<a href="/admin/listings/csv">Export CSV</a>',
        "<h2>Deactivated</h2>",
        "Old Show",
        "<details><summary>Combined order link</summary>",
        '<a href="/admin/log">Log</a> &middot; <a href="/admin/guide">Guide</a>',
        '<p class="guide-footer"><a class="guide-link" href="/admin/guide#listings">',
        "<span>Listings guide</span>",
        '<footer class="admin-footer">',
      ]);
    });
  });

  it("renders the editor variant: money-free table, sections, no CSV or guide", async () => {
    await withRequestContext(() => {
      const html = ensureAdminSurface("editor", () =>
        adminListingsPage(populated),
      );

      expectIncludesAll(html, [
        '<a class="active" href="/admin/listings">',
        "<th>Listing name</th>",
      ]);
      assert(!html.includes("<th>Revenue</th>"));
      assert(!html.includes('href="/admin/listings/csv"'));
      expectIncludesAll(html, [
        "<h2>Deactivated</h2>",
        "<details><summary>Combined order link</summary>",
      ]);
      assert(!html.includes('href="/admin/guide#listings"'));
      expectIncludesAll(html, [
        '<footer class="admin-footer">',
        '<a href="/admin/logout">Log out</a>',
      ]);
    });
  });

  it("renders the complete owner empty state with the CSV export", async () => {
    await withRequestContext(() => {
      const html = withOwnerRole(() => adminListingsPage([]));

      expectIncludesAll(html, [
        "<title>Listings</title>",
        '<a class="active" href="/admin/listings">',
        "No listings yet",
        '<a href="/admin/listings/csv">Export CSV</a>',
      ]);
      assert(!html.includes("<h2>Deactivated</h2>"));
      assert(!html.includes("multi-booking-list"));
      expectIncludesAll(html, [
        '<p class="guide-footer"><a class="guide-link" href="/admin/guide#listings">',
        "<span>Listings guide</span>",
        '<footer class="admin-footer">',
      ]);
    });
  });

  it("renders the editor empty page without the staff-only links", async () => {
    await withRequestContext(() => {
      const html = ensureAdminSurface("editor", () => adminListingsPage([]));

      assertStringIncludes(html, "No listings yet");
      assert(!html.includes('href="/admin/listings/csv"'));
      assert(!html.includes('href="/admin/guide#listings"'));
      assertStringIncludes(html, '<footer class="admin-footer">');
    });
  });
});
