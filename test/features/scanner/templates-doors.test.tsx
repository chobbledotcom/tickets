import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { adminScannerDoorsPage } from "#features/scanner/templates.tsx";
import { t } from "#i18n";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

describe("the scanner doors page template", () => {
  beforeAll(setupAdminPageTest);

  it("lists the group and listing doors a scanner can open", () => {
    const html = withOwnerRole(() =>
      adminScannerDoorsPage({
        groupDoors: [{ name: "Camping", path: "/admin/groups/5/scanner" }],
        listingDoors: [{ name: "Main Gate", path: "/admin/listing/3/scanner" }],
      }),
    );

    expectIncludesAll(html, [
      t("admin.scanner.doors_title"),
      t("admin.scanner.doors_heading"),
      t("admin.scanner.doors_intro"),
      // Each kind gets its own heading, and each door its own link.
      t("terms.listings"),
      t("terms.groups"),
      'href="/admin/listing/3/scanner"',
      'href="/admin/groups/5/scanner"',
      "Main Gate",
      "Camping",
    ]);
    assert(!html.includes(t("admin.scanner.doors_empty")));
  });

  it("lists a lone listing door when no group door exists", () => {
    // Only one kind of door exists, so the empty check must not mistake a
    // present door of the other kind for an empty page.
    const html = withOwnerRole(() =>
      adminScannerDoorsPage({
        groupDoors: [],
        listingDoors: [{ name: "Main Gate", path: "/admin/listing/3/scanner" }],
      }),
    );

    expectIncludesAll(html, ['href="/admin/listing/3/scanner"', "Main Gate"]);
    assert(!html.includes(t("admin.scanner.doors_empty")));
  });

  it("says there is no door to scan when every door is closed", () => {
    const html = withOwnerRole(() =>
      adminScannerDoorsPage({
        groupDoors: [],
        listingDoors: [],
      }),
    );

    assertStringIncludes(html, t("admin.scanner.doors_empty"));
    // Neither kind of door link appears on the empty page.
    assert(!html.includes('href="/admin/listing/'));
    assert(!html.includes('href="/admin/groups/'));
  });
});
