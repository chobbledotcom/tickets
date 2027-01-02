/**
 * The listings index's group filter bar: one entry per stored group, the
 * chosen group marked, and the export link carrying the chosen scope.
 */

import { assert } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { adminListingsPage } from "#features/dashboard/templates.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testListingWithCount } from "#test-utils/factories.ts";

describe("the listings page group bar", () => {
  beforeAll(setupAdminPageTest);

  it("renders one entry per stored group", () => {
    const html = withOwnerRole(() =>
      adminListingsPage(
        [testListingWithCount({ name: "Active Show" })],
        undefined,
        undefined,
        undefined,
        {
          activeGroupId: null,
          groups: [
            { id: 3, name: "Autumn fair" },
            { id: 5, name: "Weekend" },
          ],
        },
      ),
    );
    expectIncludesAll(html, [
      "Group: <strong><u>All groups</u></strong>",
      'href="/admin/listings?group=3">Autumn fair</a>',
      'href="/admin/listings?group=5">Weekend</a>',
      // The export link carries the chosen scope so a filtered page exports
      // what it shows.
      'href="/admin/listings/csv"',
    ]);
  });

  it("marks the chosen group and points the CSV export at it", () => {
    const html = withOwnerRole(() =>
      adminListingsPage(
        [testListingWithCount({ name: "Active Show" })],
        undefined,
        undefined,
        undefined,
        { activeGroupId: 3, groups: [{ id: 3, name: "Autumn fair" }] },
      ),
    );
    expectIncludesAll(html, [
      '<a href="/admin/listings">All groups</a>',
      "<strong><u>Autumn fair</u></strong>",
      'href="/admin/listings/csv?group=3"',
    ]);
  });

  it("renders no group bar when the site stores no groups", () => {
    const html = withOwnerRole(() =>
      adminListingsPage([testListingWithCount({ name: "Active Show" })]),
    );
    assert(!html.includes("All groups"));
  });
});
