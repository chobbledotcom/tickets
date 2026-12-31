import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { addDays } from "#shared/dates/index.ts";
import { requireValue } from "#shared/required-value.ts";
import { todayInTz } from "#shared/timezone/index.ts";
import { createDailyListing } from "#test/integration/server/listings/_shared-setup.ts";
import { getListingActivityLog } from "#test-utils/activity-log.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { fetchListingExportCsv } from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { withRsaDecryptCount } from "#test-utils/crypto.ts";
import { submitTicketForm } from "#test-utils/csrf.ts";
import { testDate } from "#test-utils/dates.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { submitListingEdit } from "#test-utils/listing-submits.ts";
import { adminGet, setupListingAndLogin } from "#test-utils/session.ts";

describeWithEnv(
  "server listings > audit log and daily admin view",
  { db: true },
  () => {
    describe("audit logging (listing edit)", () => {
      it("logs activity when listing is updated", async () => {
        const { listing } = await setupListingAndLogin({
          maxAttendees: 100,
          thankYouUrl: "https://example.com",
        });

        await submitListingEdit(listing.id, {
          maxAttendees: "200",
          name: listing.name,
          slug: listing.slug,
          thankYouUrl: "https://example.com/updated",
        });

        const logs = await getListingActivityLog(listing.id);
        const updateLog = logs.find((l: { message: string }) =>
          l.message.includes("updated"),
        );
        assertStringIncludes(
          requireValue(updateLog, "the listing-update log entry").message,
          listing.name,
        );
      });
    });
    describe("daily listing admin view", () => {
      const validDate1 = addDays(testDate(todayInTz("UTC")), 1);
      const validDate2 = addDays(testDate(todayInTz("UTC")), 2);

      const createDailyListingWithAttendees = async () => {
        const listing = await createDailyListing();
        // Create attendees on two different dates via the public form
        await submitTicketForm(listing.slug, {
          date: validDate1,
          email: "a@test.com",
          name: "User A",
        });
        await submitTicketForm(listing.slug, {
          date: validDate1,
          email: "b@test.com",
          name: "User B",
        });
        await submitTicketForm(listing.slug, {
          date: validDate2,
          email: "c@test.com",
          name: "User C",
        });
        return listing;
      };

      /** Fetches the Attendees tab roster for a listing (with an optional
       *  query string) and returns its rendered HTML. */
      const getAttendeesRosterHtml = async (
        listing: { id: number },
        query = "",
      ): Promise<string> => {
        const response = await adminGet(
          `/admin/listing/${listing.id}/attendees${query}`,
        );
        return response.text();
      };

      /** Creates the daily listing and fetches its date1-filtered Attendees
       *  roster HTML — the shared setup for the query-preserving link checks. */
      const fetchDate1Roster = async (): Promise<{
        listing: { id: number };
        html: string;
      }> => {
        const listing = await createDailyListingWithAttendees();
        const html = await getAttendeesRosterHtml(
          listing,
          `?date=${validDate1}`,
        );
        return { html, listing };
      };

      it("shows date selector dropdown for daily listings", async () => {
        const listing = await createDailyListingWithAttendees();

        const response = await adminGet(
          `/admin/listing/${listing.id}/attendees`,
        );
        await expectHtmlResponse(
          response,
          200,
          "<select",
          "All dates",
          validDate1,
          validDate2,
        );
      });

      it("shows Date column header for daily listings", async () => {
        const listing = await createDailyListingWithAttendees();

        const response = await adminGet(
          `/admin/listing/${listing.id}/attendees`,
        );
        const html = await response.text();
        assertStringIncludes(html, "<th>Date</th>");
      });

      it("does not show Date column for standard listings", async () => {
        const { listing, cookie } = await setupListingAndLogin();

        const response = await awaitTestRequest(
          `/admin/listing/${listing.id}`,
          {
            cookie,
          },
        );
        const html = await response.text();
        assert(!html.includes("<th>Date</th>"));
      });

      it("filters attendees by ?date= parameter", async () => {
        const listing = await createDailyListingWithAttendees();

        // Filter to date1 — should show 2 attendees (User A and User B)
        const html = await getAttendeesRosterHtml(
          listing,
          `?date=${validDate1}`,
        );
        expectIncludesAll(html, ["User A", "User B"]);
        assert(!html.includes("User C"));
      });

      for (const route of ["attendees", "export"]) {
        it(`opens only the selected day's personal data for ${route}`, async () => {
          const listing = await createDailyListingWithAttendees();
          const path = `/admin/listing/${listing.id}/${route}`;
          const { result, rsaDecryptCount } = await withRsaDecryptCount(() =>
            adminGet(`${path}?date=${validDate2}`),
          );
          const html = await result.text();
          assertStringIncludes(html, "User C");
          assert(!html.includes("User A"));
          expect(rsaDecryptCount).toBe(1);
        });
      }

      it("scopes the roster to the active date on the Attendees tab", async () => {
        const listing = await createDailyListingWithAttendees();

        const response = await adminGet(
          `/admin/listing/${listing.id}/attendees?date=${validDate1}`,
        );
        const html = await response.text();
        // The date filter scopes the roster to date1's two bookings, and the
        // date selector marks that date as the active option.
        expectIncludesAll(html, ["User A", "User B"]);
        assert(!html.includes("User C"));
        assertStringIncludes(
          html,
          `/admin/listing/${listing.id}/attendees?date=${validDate1}" selected`,
        );
      });

      it("shows total count without date filter", async () => {
        const listing = await createDailyListingWithAttendees();

        const response = await adminGet(`/admin/listing/${listing.id}`);
        const html = await response.text();
        expectIncludesAll(html, ["(total)", "Capacity of"]);
      });

      it("date filter composes with check-in filter", async () => {
        const listing = await createDailyListingWithAttendees();

        // Filter to date1 + checked out — should show both since none are checked in
        const html = await getAttendeesRosterHtml(
          listing,
          `?filter=out&date=${validDate1}`,
        );
        expectIncludesAll(html, ["User A", "User B"]);
        assert(!html.includes("User C"));
      });

      it("ignores a malformed ?date= and shows all attendees", async () => {
        const listing = await createDailyListingWithAttendees();
        // A bogus date is rejected rather than treated as a filter, so the roster
        // is not emptied — every date's attendees still show.
        const response = await adminGet(
          `/admin/listing/${listing.id}/attendees?date=not-a-date`,
        );
        const html = await response.text();
        expectIncludesAll(html, ["User A", "User C"]);
      });

      it("shows a date-scoped capacity summary on the roster, only when dated", async () => {
        const listing = await createDailyListingWithAttendees();
        // With a valid date the roster carries the per-date capacity summary
        // (the Overview tab only ever shows whole-listing totals).
        const dated = await (
          await adminGet(
            `/admin/listing/${listing.id}/attendees?date=${validDate1}`,
          )
        ).text();
        assertStringIncludes(dated, 'class="listing-details-table"');
        // Without a date the roster shows no capacity table.
        const undated = await (
          await adminGet(`/admin/listing/${listing.id}/attendees`)
        ).text();
        assert(!undated.includes('class="listing-details-table"'));
      });

      it("ignores ?date= for standard listings", async () => {
        const { listing, cookie } = await setupListingAndLogin();
        await createTestAttendee(
          listing.id,
          listing.slug,
          "Standard User",
          "std@test.com",
        );

        // Even with ?date= param, standard listings show all attendees
        const response = await awaitTestRequest(
          `/admin/listing/${listing.id}/attendees?date=2026-03-15`,
          { cookie },
        );
        const html = await response.text();
        assertStringIncludes(html, "Standard User");
        assert(!html.includes("<th>Date</th>"));
      });

      it("CSV export includes Date column for daily listings", async () => {
        const listing = await createDailyListingWithAttendees();

        const response = await adminGet(`/admin/listing/${listing.id}/export`);
        await expectHtmlResponse(response, 200, "Date,Name,Email");
      });

      it("CSV export excludes Date column for standard listings", async () => {
        const { listing, cookie } = await setupListingAndLogin();
        await createTestAttendee(
          listing.id,
          listing.slug,
          "CSV User",
          "csv@test.com",
        );

        const csv = await fetchListingExportCsv(listing.id, cookie);
        expect(csv.startsWith("Name,Email")).toBe(true);
      });

      it("CSV export filters by ?date= for daily listings", async () => {
        const listing = await createDailyListingWithAttendees();

        const response = await adminGet(
          `/admin/listing/${listing.id}/export?date=${validDate2}`,
        );
        const csv = await response.text();
        assertStringIncludes(csv, "User C");
        assert(!csv.includes("User A"));
      });

      it("CSV export filename includes date when filtered", async () => {
        const listing = await createDailyListingWithAttendees();

        const response = await adminGet(
          `/admin/listing/${listing.id}/export?date=${validDate1}`,
        );
        const disposition = response.headers.get("content-disposition") ?? "";
        expectIncludesAll(disposition, [validDate1, "_attendees.csv"]);
      });

      it("Export CSV link includes ?date= when filter is active", async () => {
        const { listing, html } = await fetchDate1Roster();
        assertStringIncludes(
          html,
          `/admin/listing/${listing.id}/export?date=${validDate1}`,
        );
      });

      it("filter links preserve ?date= query parameter", async () => {
        const { listing, html } = await fetchDate1Roster();
        expectIncludesAll(html, [
          `/admin/listing/${listing.id}/attendees?filter=in&amp;date=${validDate1}`,
          `/admin/listing/${listing.id}/attendees?filter=out&amp;date=${validDate1}`,
        ]);
      });
    });
  },
);
