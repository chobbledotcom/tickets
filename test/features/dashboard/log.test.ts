import { assert } from "@std/assert";
import { it } from "@std/testing/bdd";
import { logActivity } from "#test-utils/activity-log.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { assertAdminHtmlWithCookie } from "#test-utils/assertions/html.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  adminGet,
  createTestManagerSession,
  setupListingAndLogin,
} from "#test-utils/session.ts";

describeWithEnv("admin activity log", { db: true }, () => {
  it("shows log page when authenticated", async () => {
    await createTestListing({ maxAttendees: 50, name: "Log Test" });
    await expectHtmlResponse(await adminGet("/admin/log"), 200, "Log");
  });

  it("shows log page for manager", async () => {
    const managerCookie = await createTestManagerSession();
    await assertAdminHtmlWithCookie("/admin/log", managerCookie, "Log");
  });

  it("shows only the most recent 200 entries", async () => {
    for (let index = 0; index < 201; index++) {
      await logActivity(`Action ${index}`);
    }
    const html = await (await adminGet("/admin/log")).text();
    expectIncludesAll(html, [
      "Showing the most recent 200 entries",
      "Action 200",
      "Action 1",
    ]);
    assert(!html.includes("Action 0</td>"));
  });

  it("does not mark exactly 200 entries as truncated", async () => {
    for (let index = 0; index < 200; index++) {
      await logActivity(`Exact action ${index}`);
    }
    const html = await (await adminGet("/admin/log")).text();
    assert(!html.includes("Showing the most recent 200 entries"));
  });

  it("links each entry to its attendee and listing by name", async () => {
    const { listing, cookie } = await setupListingAndLogin({
      maxAttendees: 50,
      name: "Gala Dinner",
    });
    const attendee = await createTestAttendee(
      listing.id,
      listing.slug,
      "Ada Lovelace",
      "ada@example.com",
    );
    await logActivity("Balance updated", listing.id, attendee.id);

    const html = await (
      await awaitTestRequest("/admin/log", { cookie })
    ).text();
    expectIncludesAll(html, [
      `<a href="/admin/attendees/${attendee.id}">Ada Lovelace</a>`,
      `<a href="/admin/listing/${listing.id}">Gala Dinner</a>`,
    ]);
  });
});
