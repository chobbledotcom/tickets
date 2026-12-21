import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { attendeesApi } from "#db/attendees/api.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { oneLineAttendeeForm } from "#test-utils/attendee-form/_shared-setup.ts";
import { extractInputValue } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  attendeeLineFields,
  buildAttendeeEditForm,
  getAttendeesRaw,
  stubRefusedAtomicCreate,
} from "#test-utils/db-helpers/attendees.ts";
import { attendeeWithoutBookings } from "#test-utils/db-helpers/booking-shapes.ts";
import { listingWithAttendee } from "#test-utils/db-helpers/listing-attendee.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { withMocks } from "#test-utils/mocks.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

const expectAttendeeDraft = async (
  response: Response,
  message: string,
  name: string,
  status = 422,
): Promise<string> => {
  const html = await expectFormError(response, message, status);
  expect(extractInputValue(html, "name")).toBe(name);
  return html;
};

describeWithEnv(
  "server (unified attendee form) — error paths",
  { db: true },
  () => {
    describe("error paths and edge cases", () => {
      it("create re-renders with an error when no listing line is filled in", async () => {
        const event = await createTestListing({ maxAttendees: 100 });
        const { response } = await adminFormPost("/admin/attendees/new", {
          name: "No Lines",
        });
        await expectAttendeeDraft(
          response,
          "Add at least one listing",
          "No Lines",
        );
        expect(await getAttendeesRaw(event.id)).toEqual([]);
      });

      it("create re-renders with error when atomic create fails with capacity_exceeded", async () => {
        const event = await createTestListing({ maxAttendees: 100 });
        await withMocks(stubRefusedAtomicCreate, async () => {
          const { response } = await adminFormPost("/admin/attendees/new", {
            name: "Cap",
            ...attendeeLineFields([
              { eventId: event.id, quantity: Number("1") },
            ]),
          });
          await expectAttendeeDraft(response, "Not enough spots", "Cap", 409);
        });
        expect(await getAttendeesRaw(event.id)).toEqual([]);
      });

      it("treats a non-numeric quantity as not booked", async () => {
        const event = await createTestListing({
          maxAttendees: 100,
          maxQuantity: 2,
        });
        const { response } = await adminFormPost("/admin/attendees/new", {
          name: "Valid",
          ...attendeeLineFields([
            { eventId: event.id, quantity: Number("abc") },
          ]),
        });
        await expectAttendeeDraft(
          response,
          "Add at least one listing",
          "Valid",
        );
        expect(await getAttendeesRaw(event.id)).toEqual([]);
      });

      it("create re-renders with line-level error only (no attendee error)", async () => {
        const event = await createTestListing({
          maxAttendees: 100,
          maxQuantity: 2,
        });
        const { response } = await adminFormPost("/admin/attendees/new", {
          name: "Valid Name",
          ...attendeeLineFields([{ eventId: event.id, quantity: Number("5") }]),
        });
        await expectAttendeeDraft(
          response,
          "Quantity must be at most 2.",
          "Valid Name",
        );
        expect(await getAttendeesRaw(event.id)).toEqual([]);
      });

      it("create rejects a malformed email and saves nothing", async () => {
        const event = await createTestListing({
          maxAttendees: 100,
          maxQuantity: 5,
        });
        const { response } = await adminFormPost(
          "/admin/attendees/new",
          oneLineAttendeeForm({
            email: "not-an-email",
            eventId: event.id,
            name: "Valid Name",
          }),
        );
        const html = await expectAttendeeDraft(
          response,
          "Please enter a valid email address",
          "Valid Name",
        );
        expect(extractInputValue(html, "email")).toBe("not-an-email");
        expect(await getAttendeesRaw(event.id)).toEqual([]);
      });

      it("create requires a start date for a booked daily listing", async () => {
        const daily = await createDailyTestListing({
          name: "Daily Needs Date",
        });
        const { response } = await adminFormPost("/admin/attendees/new", {
          name: "Dateless",
          ...attendeeLineFields([{ eventId: daily.id, quantity: Number("1") }]),
        });
        // The shared start date is missing, so the daily booking can't be saved.
        // The date error is a focusable alert (autofocus + tabindex), so the
        // browser scrolls straight to it instead of leaving the operator at the
        // top of the page — no JavaScript involved.
        const html = await expectHtmlResponse(
          response,
          422,
          `<div autofocus class="error" role="alert" tabindex="-1">A start date is required`,
          // The name field gives up its default autofocus so it doesn't win the
          // focus race over the (lower) date error.
          `autocomplete="off" id="name"`,
        );
        assert(!html.includes(`autocomplete="off" autofocus id="name"`));
        expect(extractInputValue(html, "name")).toBe("Dateless");
        expect(await getAttendeesRaw(daily.id)).toEqual([]);
      });

      it("edit that un-books every listing re-renders with the no-lines error", async () => {
        const { attendee, listing: event } = await listingWithAttendee(
          100,
          "Blank",
          "blank@example.com",
        );
        const before = await getAttendeesRaw(event.id);
        expect(before).toHaveLength(1);
        // Set the only booked listing to quantity 0 — nothing remains booked.
        const { response } = await adminFormPost(
          `/admin/attendees/${attendee.id}`,
          {
            name: "Blank",
            ...attendeeLineFields([
              { eventId: event.id, quantity: Number("0") },
            ]),
          },
        );
        await expectAttendeeDraft(
          response,
          "Add at least one listing",
          "Blank",
        );
        expect(await getAttendeesRaw(event.id)).toEqual(before);
      });

      it("edit re-renders preserving data when capacity is exceeded", async () => {
        const { attendee, listing: event } = await listingWithAttendee(
          100,
          "Cap",
          "cap@example.com",
        );
        const before = await getAttendeesRaw(event.id);
        await withMocks(
          () =>
            stub(attendeesApi, "applyAttendeeAtomicEdit", () =>
              Promise.resolve({
                listingIds: [event.id],
                reason: "capacity_exceeded" as const,
                success: false,
              }),
            ),
          async () => {
            const form = await buildAttendeeEditForm(attendee.id, {
              name: "Cap Edited",
            });
            const { response } = await adminFormPost(
              `/admin/attendees/${attendee.id}`,
              form,
            );
            await expectAttendeeDraft(
              response,
              "nothing was saved",
              "Cap Edited",
              409,
            );
          },
        );
        expect(await getAttendeesRaw(event.id)).toEqual(before);
      });

      it("GET edit page for attendee with no bookings renders with no questions", async () => {
        const { attendee } = await attendeeWithoutBookings("Orphan");
        const response = await adminGet(`/admin/attendees/${attendee.id}`);
        await expectHtmlResponse(response, 200, "<h1>Orphan</h1>");
      });

      it("POST edit for attendee with no bookings re-renders with no_lines error", async () => {
        const { attendee } = await attendeeWithoutBookings("Orphan");
        const { response } = await adminFormPost(
          `/admin/attendees/${attendee.id}`,
          { name: "Orphan" },
        );
        await expectAttendeeDraft(
          response,
          "Add at least one listing",
          "Orphan",
        );
      });
    });
  },
);
