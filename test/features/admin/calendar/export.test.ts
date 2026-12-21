import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getDb, queryOne } from "#db/client.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import { addDays } from "#shared/dates.ts";
import { todayInTz } from "#shared/timezone.ts";
import {
  bookDailyTicket,
  fetchCalendarResponse,
  tomorrow,
} from "#test/features/admin/calendar-test-helpers.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import {
  expectCsvDownloadHeaders,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { submitTicketForm } from "#test-utils/csrf.ts";
import { testDate } from "#test-utils/dates.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupTwoDailyBookingAttendees } from "#test-utils/db-helpers/daily-booking-pairs.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { assignBookingToAgent } from "#test-utils/logistics.ts";
import { featureSetting, withSetting } from "#test-utils/settings.ts";
import {
  setupDailyBooking,
  setupMixedBookings,
  setupTwoDailyBookings,
} from "./shared.ts";

describeWithEnv(
  "admin calendar export",
  { db: true, env: { NTFY_URL: undefined }, triggers: true },
  () => {
    describe("GET /admin/calendar/export", () => {
      it("requires a valid date for export", async () => {
        for (const query of ["", "?date=2026-02-30"]) {
          const response = await fetchCalendarResponse(
            `/admin/calendar/export${query}`,
          );
          await expectFormError(response, "Select a date to export", 400);
        }
      });

      it("returns CSV with correct headers", async () => {
        const { date } = await setupDailyBooking();

        const response = await fetchCalendarResponse(
          `/admin/calendar/export?date=${date}`,
        );
        expectCsvDownloadHeaders(response, `calendar_${date}_attendees.csv`);
      });

      it("includes Listing and Date columns in CSV", async () => {
        const { listing, date } = await setupDailyBooking();

        const response = await fetchCalendarResponse(
          `/admin/calendar/export?date=${date}`,
        );
        const csv = await response.text();
        const lines = csv.split("\n");
        expect(lines[0]).toBe(
          "Listing,Type,Date,Name,Email,Phone,Address,Special Instructions,Quantity,Ordered,Price Paid,Transaction ID,Checked In,Order Token,Order URL",
        );
        assertStringIncludes(lines[1] ?? "", listing.name);
        assertStringIncludes(lines[1] ?? "", date);
        assertStringIncludes(lines[1] ?? "", "User A");
        assertStringIncludes(lines[1] ?? "", "Customer");
      });

      it("includes attendees from multiple listings", async () => {
        const { listing1, listing2 } = await setupTwoDailyBookings();

        const response = await fetchCalendarResponse(
          `/admin/calendar/export?date=${tomorrow()}`,
        );
        const csv = await response.text();
        expectIncludesAll(csv, [
          "User A",
          "User B",
          listing1.name,
          listing2.name,
        ]);
      });

      it("returns empty CSV when no attendees for date", async () => {
        const validDate = tomorrow();
        await createDailyTestListing();

        const response = await fetchCalendarResponse(
          `/admin/calendar/export?date=${validDate}`,
        );
        const csv = await response.text();
        const lines = csv.split("\n");
        expect(lines).toHaveLength(1);
        assertStringIncludes(lines[0] ?? "", "Listing,Type,Date,Name");
      });

      it("includes standard listing attendees in CSV export", async () => {
        const listing = await createTestListing({
          date: "2026-06-15T14:00",
          name: "Concert",
        });
        await submitTicketForm(listing.slug, {
          email: "csvfan@test.com",
          name: "CSV Fan",
        });

        const response = await fetchCalendarResponse(
          "/admin/calendar/export?date=2026-06-15",
        );
        const csv = await response.text();
        expectIncludesAll(csv, ["Concert", "CSV Fan"]);
      });

      it("includes mixed daily and standard attendees in CSV export", async () => {
        const listingDate = addDays(testDate(todayInTz("UTC")), 3);
        const { dailyListing } = await setupMixedBookings(
          listingDate,
          "Daily CSV",
          "Standard CSV",
        );

        const response = await fetchCalendarResponse(
          `/admin/calendar/export?date=${listingDate}`,
        );
        const csv = await response.text();
        expectIncludesAll(csv, [
          "Daily CSV",
          "Standard CSV",
          dailyListing.name,
          "Workshop",
        ]);
      });

      it("exports newest bookings first", async () => {
        const { attendeeOn, date, listing1, listing2 } =
          await setupTwoDailyBookingAttendees();
        // Pin the registration stamps so the expected order is exact no
        // matter how far apart the two bookings land within the test run.
        await getDb().execute(
          sql`UPDATE attendees SET created = ${"2020-01-01T00:00:00.000Z"} WHERE id = ${attendeeOn(listing1.id)}`,
        );
        await getDb().execute(
          sql`UPDATE attendees SET created = ${"2021-01-01T00:00:00.000Z"} WHERE id = ${attendeeOn(listing2.id)}`,
        );

        const response = await fetchCalendarResponse(
          `/admin/calendar/export?date=${date}`,
        );
        const lines = (await response.text()).split("\n");
        // User B registered later, so their row leads the export.
        assertStringIncludes(lines[1] ?? "", "User B");
        assertStringIncludes(lines[2] ?? "", "User A");
      });

      it("adds logistics run-sheet columns for logistics bookings", async () => {
        await withSetting(featureSetting("logistics"), async () => {
          const vanOne = (
            await records.logistics_agents.insert({ name: "Van One" })
          ).id;
          const listing = await createDailyTestListing({
            usesLogistics: true,
          });
          const date = tomorrow();
          await bookDailyTicket(listing.slug, {
            date,
            email: "a@test.com",
            name: "User A",
          });
          const booking = await queryOne<{ attendee_id: number }>(
            sql`SELECT attendee_id FROM listing_attendees WHERE listing_id = ${listing.id}`,
          );
          await assignBookingToAgent(
            booking!.attendee_id,
            listing.id,
            vanOne,
            date,
          );

          const response = await fetchCalendarResponse(
            `/admin/calendar/export?date=${date}`,
          );
          const csv = await response.text();
          expectIncludesAll(csv, ["Start Agent", "Van One"]);
        });
      });
    });
  },
);
