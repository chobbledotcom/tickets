import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { expectExcludesAll } from "#test-utils/assertions/absent.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestAttendeeDirect,
  createTestAttendeeWithToken,
} from "#test-utils/db-helpers/attendees.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import { testCookie } from "#test-utils/session.ts";

describeWithEnv("scanned tickets", { db: true }, () => {
  it("keeps door actions after the sales cutoff but shows only status for a site update", async () => {
    const { attendee, listing, token } = await createTestAttendeeWithToken(
      "Lee",
      "lee@example.com",
    );
    const party = await createTestAttendeeDirect(
      listing.id,
      "Sam",
      "sam@example.com",
      2,
    );
    const path = `/checkin/${token}+${party.token}`;
    const row = `/admin/listing/${listing.id}/attendee`;
    const singleAction = `${row}/${attendee.id}/checkin`;
    const partyAction = `${row}/${party.attendee.id}/checkin`;
    const listingLink = `href="/admin/listing/${listing.id}"`;
    const staff = createApp(inProcess, await testCookie());
    const { cookie } = await createTestScannerSession();
    const scanner = createApp(inProcess, cookie);

    {
      using _update = withEnv({ UPDATE_IN_PROGRESS: "1" });
      const detail = await staff.get(`/admin/attendees/${party.attendee.id}`);
      expect(detail.status).toBe(200);
      expect(detail.html).toContain("0/2");
      expectExcludesAll(detail.html, ["data-attendee-checkins=", partyAction]);
    }

    for (const [action, status] of [
      ["bulk-checkin", "Not checked in"],
      ["bulk-checkout", "Checked in"],
    ] as const) {
      {
        using _update = withEnv({ UPDATE_IN_PROGRESS: "1" });
        for (const app of [staff, scanner]) {
          const page = await app.get(path);
          expect(page.status).toBe(200);
          expectIncludesAll(page.html, ["Lee", "Sam", status]);
          expectExcludesAll(page.html, [
            `action="${path}"`,
            singleAction,
            partyAction,
            'name="checkIn"',
          ]);
          expect(page.html.includes(listingLink)).toBe(app === staff);
        }
      }

      using _cutoff = withEnv({ READ_ONLY_FROM: "2000-01-01" });
      const staffPage = await staff.get(path);
      const bulk = `class="${action}"`;
      expectIncludesAll(staffPage.html, [
        bulk,
        `action="${singleAction}"`,
        `href="${partyAction}?`,
      ]);
      const door = await scanner.get(path);
      expectIncludesAll(door.html, [bulk, status]);
      expectExcludesAll(door.html, [singleAction, partyAction, listingLink]);
      expect((await scanner.submitPage(door, path)).status).toBe(302);
    }
  });
});
