/**
 * The link to a listing's admin page, and the data-page opener that the
 * backup and update dashboards share.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it as test } from "@std/testing/bdd";
import {
  adminListingLink,
  flashDataPage,
} from "#templates/admin/admin-page.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

describe("the link to a listing's admin page", () => {
  beforeAll(setupAdminPageTest);

  test("names the listing and points at its own page", () => {
    const html = String(adminListingLink({ id: 12, name: "Gala Night" }));

    expect(html).toBe('<a href="/admin/listing/12">Gala Night</a>');
  });
});

describe("the data-page opener the backup and update dashboards share", () => {
  beforeAll(setupAdminPageTest);

  const opener = (route: "backup" | "update") =>
    flashDataPage<{ note: string }>(
      "backup.page_title",
      route,
      "backups",
      ({ note }) => <p>{note}</p>,
    );

  test("marks the nav section the caller names, and renders the body and notices", () => {
    const html = opener("backup")(
      OWNER_SESSION,
      { note: "Snapshot" },
      "Restore failed",
      "Backup saved",
    );

    expectIncludesAll(html, [
      "<title>Database backup</title>",
      'class="active" href="/admin/backup"',
      "<p>Snapshot</p>",
      "Restore failed",
      "Backup saved",
    ]);
    expect(html.indexOf("Restore failed")).toBeLessThan(
      html.indexOf("<p>Snapshot</p>"),
    );
    expect(html.indexOf("<p>Snapshot</p>")).toBeLessThan(
      html.indexOf('href="/admin/guide#backups"'),
    );
  });

  test("a route that the nav does not link marks nothing", () => {
    const html = opener("update")(OWNER_SESSION, { note: "Snapshot" });

    assert(!html.includes('class="active"'));
    assertStringIncludes(html, "<p>Snapshot</p>");
  });
});
