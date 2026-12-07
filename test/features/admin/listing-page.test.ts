/**
 * The listing record page: which tabs and actions each role and each listing
 * state gets. Every entry repeats the gate its target route enforces, so a
 * link that renders is always one the viewer can follow.
 */

import { assert, assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { readOneRow } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";
import { awaitTestRequest } from "#test-utils/mocks.ts";
import {
  adminFormPost,
  adminGet,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

const tabsOf = (html: string, id: number): string[] =>
  [...html.matchAll(new RegExp(`href="/admin/listing/${id}/(\\w+)"`, "g"))].map(
    (match) => match[1]!,
  );

describeWithEnv("the listing page", { db: true }, () => {
  it("opens on the overview record sheet and names the listing", async () => {
    const listing = await createTestListing({
      name: "Castle Hire",
      unitPrice: 1500,
    });

    const response = await adminGet(`/admin/listing/${listing.id}`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expectIncludesAll(html, [
      "<h1>Listing: Castle Hire</h1>",
      'class="record-sheet listing-record"',
      'class="record-sheet-rail"',
      'class="record-sheet-document"',
      "Open scanner",
      "View customers",
      "Listing details",
      "Sharing and links",
      "Recent activity",
      `/admin/ledger?listing=${listing.id}`,
    ]);
    expect(html.indexOf('id="income-ledger"')).toBeLessThan(
      html.indexOf("<h3>Sharing and links</h3>"),
    );
    expect(html.indexOf("<h3>Sharing and links</h3>")).toBeLessThan(
      html.indexOf("<h3>Recent activity</h3>"),
    );
    assertArrayIncludes(tabsOf(html, listing.id), ["attendees"]);
  });

  it("gates rail actions on purchase-only and read-only mode", async () => {
    const listing = await createTestListing({
      name: "Digital Pack",
      purchaseOnly: true,
    });
    using _env = withEnv({ READ_ONLY_FROM: "2000-01-01" });

    const html = await (await adminGet(`/admin/listing/${listing.id}`)).text();

    assert(!html.includes("Open scanner"));
    assertStringIncludes(html, "View customers");
    assert(!html.includes(`href="/admin/listing/${listing.id}/edit"`));
  });

  it("shows the notes banner above every tab and the add-note link", async () => {
    const listing = await createTestListing({ name: "Noted listing" });
    await adminFormPost(`/admin/listing/${listing.id}/note`, {
      note: "Check the **wording**",
    });

    // The notes live in the page banner, so a non-overview tab shows them too.
    const html = await (
      await adminGet(`/admin/listing/${listing.id}/actions`)
    ).text();
    expectIncludesAll(html, [
      "<strong>wording</strong>",
      // The add-note link sits beside the heading, returning to the listing page.
      "Add a note",
      `/admin/listing/${listing.id}/note?return_url=%2Fadmin%2Flisting%2F${listing.id}`,
    ]);
  });

  it("marks the listings list as the section it belongs to", async () => {
    const listing = await createTestListing({ name: "Section" });

    const html = await (await adminGet(`/admin/listing/${listing.id}`)).text();

    assertStringIncludes(html, `<a class="active" href="/admin/listings">`);
  });

  it("opens an editor on edit and keeps the attendee tabs shut", async () => {
    const listing = await createTestListing({ name: "Editor View" });
    const { cookie } = await createTestEditorSession();

    const page = await awaitTestRequest(`/admin/listing/${listing.id}`, {
      cookie,
    });
    const attendees = await awaitTestRequest(
      `/admin/listing/${listing.id}/attendees`,
      { cookie },
    );

    expect(page.status).toBe(200);
    assertStringIncludes(
      await page.text(),
      `<a aria-current="page" class="active" href="/admin/listing/${listing.id}/edit">Edit</a>`,
    );
    expect(attendees.status).toBe(404);
  });

  it("offers deactivate on a live listing and reactivate on a dead one", async () => {
    // The two are opposites, so exactly one is ever offered.
    const listing = await createTestListing({ name: "Lifecycle" });
    const actions = async () =>
      await (await adminGet(`/admin/listing/${listing.id}/actions`)).text();

    const live = await actions();
    await adminFormPost(`/admin/listing/${listing.id}/deactivate`, {
      confirmIdentifier: listing.name,
    });
    const dead = await actions();

    assertStringIncludes(
      live,
      `href="/admin/listing/${listing.id}/deactivate"`,
    );
    assert(!live.includes(`href="/admin/listing/${listing.id}/reactivate"`));
    expect(
      await readOneRow(
        from(tables.listings).where({ id: listing.id }).pick("active"),
      ),
    ).toEqual({ active: false });
    assertStringIncludes(
      dead,
      `href="/admin/listing/${listing.id}/reactivate"`,
    );
    assert(!dead.includes(`href="/admin/listing/${listing.id}/deactivate"`));
  });

  it("keeps delete and refund from an editor, and offers them export", async () => {
    const listing = await createTestListing({ name: "Editor Actions" });
    const { cookie } = await createTestEditorSession();

    const html = await (
      await awaitTestRequest(`/admin/listing/${listing.id}/actions`, { cookie })
    ).text();

    expectIncludesAll(html, [
      `href="/admin/listing/${listing.id}/export.json"`,
      `href="/admin/listing/${listing.id}/duplicate"`,
    ]);
    assert(!html.includes(`href="/admin/listing/${listing.id}/delete"`));
    assert(!html.includes(`href="/admin/listing/${listing.id}/refund-all"`));
  });

  it("keeps the owner-only actions from a manager", async () => {
    // Emailing and refunding move money or reach customers, so both stay with
    // the owner even though a manager is staff.
    const listing = await createTestListing({ name: "Manager Actions" });
    const cookie = await createTestManagerSession();

    const html = await (
      await awaitTestRequest(`/admin/listing/${listing.id}/actions`, { cookie })
    ).text();

    assertStringIncludes(html, `href="/admin/listing/${listing.id}/delete"`);
    assert(!html.includes(`href="/admin/listing/${listing.id}/refund-all"`));
    assert(!html.includes("/admin/emails?"));
  });
});
