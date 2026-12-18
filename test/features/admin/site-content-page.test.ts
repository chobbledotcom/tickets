/**
 * The Site content page shell: Edit, any extra tabs, Images, then Actions.
 * News and Site pages are both built from it, so this drives the shell itself
 * with a stand-in record rather than one of them.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { Raw } from "#jsx/jsx-runtime.ts";
import { panelTab } from "#routes/admin/entity-write-tab.ts";
import { defineSiteContentPage } from "#routes/admin/site-content-page.ts";
import {
  type AdminRecord,
  type RecordShapeOf,
  recordSurfaceOf,
} from "#shared/rest/record-contract.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupTestEncryptionKey } from "#test-utils/env.ts";
import { withStorageEnabled } from "#test-utils/mocks.ts";
import { getTestAuthSession } from "#test-utils/session.ts";
import { useFeatures } from "#test-utils/settings.ts";

type Leaflet = { id: number; name: string };

const LEAFLET: Leaflet = { id: 3, name: "Opening times" };

const leafletRecord = {
  ...recordSurfaceOf("sitePages"),
  load: (id: number) => Promise.resolve(id === 404 ? null : LEAFLET),
} as AdminRecord<RecordShapeOf<Leaflet, Leaflet>>;

const page = defineSiteContentPage(leafletRecord, {
  editPanel: (leaflet) => Raw({ html: `<p>Edit ${leaflet.name}</p>` }),
  extraTabs: [
    panelTab<Leaflet>("items", "entity.tab.items", () =>
      Promise.resolve(Raw({ html: "<p>Items</p>" })),
    ),
  ],
  itemType: "page",
});

describeWithEnv("a site content page", { db: true }, () => {
  useFeatures("site");
  it("opens on the edit tab and titles itself with the record", async () => {
    setupTestEncryptionKey();
    const session = await getTestAuthSession();

    const response = await page.renderPage(session, 3, "");
    const html = await response.text();

    expect(response.status).toBe(200);
    expectIncludesAll(html, [
      "<h1>Opening times</h1>",
      "<p>Edit Opening times</p>",
    ]);
  });

  it("puts the extra tabs between edit and actions", async () => {
    const session = await getTestAuthSession();

    const html = await (await page.renderPage(session, 3, "")).text();
    const order = ["/edit", "/items", "/actions"].map((slug) =>
      html.indexOf(`href="/admin/site/pages/3${slug}"`),
    );

    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("leaves out the images tab when no storage is configured", async () => {
    // The tab would open a picture manager with nowhere to put pictures.
    const session = await getTestAuthSession();

    const html = await (await page.renderPage(session, 3, "")).text();

    assert(!html.includes('href="/admin/site/pages/3/images"'));
  });

  it("adds the images tab once a storage zone is configured", async () => {
    const session = await getTestAuthSession();

    const html = await withStorageEnabled(async () =>
      (await page.renderPage(session, 3, "")).text(),
    );

    assertStringIncludes(html, 'href="/admin/site/pages/3/images">Images</a>');
  });

  it("links the guide section the page belongs to", async () => {
    const session = await getTestAuthSession();

    const html = await (await page.renderPage(session, 3, "")).text();

    assertStringIncludes(html, 'href="/admin/guide#public-site"');
  });

  it("offers deleting the record on the actions tab", async () => {
    const session = await getTestAuthSession();

    const html = await (await page.renderPage(session, 3, "actions")).text();

    assertStringIncludes(html, 'href="/admin/site/pages/3/delete"');
  });

  it("answers 404 for a record that is not there", async () => {
    const session = await getTestAuthSession();

    expect((await page.renderPage(session, 404, "")).status).toBe(404);
  });
});
