import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import { deleteListing } from "#db/listings/delete.ts";
import { handleRequest } from "#routes";
import type { AttendeeFormLine } from "#routes/admin/attendee-form-model.ts";
import {
  anyNoQuantityLineMatches,
  attendeeActions,
  attendeeActionUrlWithReturn,
  emailPendingForAdminLines,
  loadAttendeeForListing,
} from "#routes/admin/attendees-route-helpers.ts";
import { getSearchParam } from "#routes/url.ts";
import { PENDING_NOTIFICATION } from "#shared/attendees/notification-flags.ts";
import { storedListingFields } from "#shared/listing-fields.ts";
import { setupRefundTest } from "#test/features/admin/refunds-helpers.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { attendeeFormLine } from "#test-utils/attendee-form-factories.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { claimCurrentAttendeeRows } from "#test-utils/payment-claim.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";
import { refundUrl } from "#test-utils/refund-routes.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { withTestSession } from "#test-utils/session.ts";

describeWithEnv("admin attendee action loaders", { db: true }, () => {
  it("keeps a return address in attendee action URLs only when one exists", () => {
    expect(
      attendeeActionUrlWithReturn(7, "refund", "/admin/calendar#paid"),
    ).toBe("/admin/attendees/7/refund?return_url=%2Fadmin%2Fcalendar%23paid");
    expect(attendeeActionUrlWithReturn(7, "refund", "")).toBe(
      "/admin/attendees/7/refund",
    );
    expect(
      getSearchParam(
        new Request(
          "https://example.test/admin?return_url=%2Fadmin%2Fcalendar",
        ),
        "return_url",
      ),
    ).toBe("/admin/calendar");
  });

  it("returns 404 when the chosen listing disappears during the load", async () => {
    const ctx = await setupRefundTest("pi_listing_deleted_during_load");
    const realDb = getDb();
    let removed = false;
    const restoreDb = wrapDbClient({
      batch: () => {},
      execute: (statement) => {
        if (
          removed ||
          !statement.sql.includes("SELECT listingAttendee.listing_id")
        ) {
          return null;
        }
        removed = true;
        return (async () => {
          const selected = await realDb.execute(statement);
          await deleteListing(ctx.listing.id);
          return selected;
        })();
      },
    });

    try {
      const response = await awaitTestRequest(refundUrl(ctx.attendee.id), {
        cookie: ctx.cookie,
      });
      expect(response.status).toBe(404);
    } finally {
      restoreDb();
    }
    expect(removed).toBe(true);
  });

  it("renders a guarded attendee action as a bad request", async () => {
    const ctx = await setupRefundTest("pi_moving_get");
    await claimCurrentAttendeeRows([ctx.attendee.id]);

    const response = await awaitTestRequest(refundUrl(ctx.attendee.id), {
      cookie: ctx.cookie,
    });
    const html = await response.text();

    expect(response.status).toBe(400);
    assertStringIncludes(html, "Refresh payment status");
    assert(!html.includes("Refund Customer</button>"));
    assert(!html.includes('name="confirmIdentifier"'));
  });

  it("names the attendee field and preserves the return address on a refused confirmation", async () => {
    const ctx = await setupRefundTest("pi_test_789");
    const returnUrl = "/admin/calendar#paid";
    const response = await handleRequest(
      mockFormRequest(
        refundUrl(ctx.attendee.id),
        {
          confirmIdentifier: "Wrong Name",
          csrfToken: ctx.csrfToken,
          returnUrl,
        },
        ctx.cookie,
      ),
    );

    await expectFlashRedirect(
      attendeeActionUrlWithReturn(ctx.attendee.id, "refund", returnUrl),
      "Customer name does not match. Please type the exact customer name to confirm refund.",
      false,
    )(response);
  });

  it("loadAttendeeForListing reads the attendee's booking line for the listing", async () => {
    const ctx = await setupRefundTest("pi_loader_reads_single_line");
    await withTestSession(async () => {
      const loaded = await loadAttendeeForListing(
        ctx.listing.id,
        ctx.attendee.id,
      );
      expect(loaded).not.toBeNull();
      expect(loaded!.listing.id).toBe(ctx.listing.id);
      expect(loaded!.attendee.id).toBe(ctx.attendee.id);
      expect(loaded!.attendee.name).toBe("John Doe");
    });
  });
});

it("an attendee-scoped action stays reachable without a booking", () => {
  // A no-quantity attendee still needs payment review, so the attendee scope
  // alone must keep the action available.
  expect(attendeeActions["payment-review"].isAvailable(false)).toBe(true);
  expect(attendeeActions["resend-notification"].isAvailable(false)).toBe(false);
});

const noQuantityLine = (listingId: number): AttendeeFormLine =>
  attendeeFormLine({ listingId, noQuantity: true, quantity: 0 });

it("anyNoQuantityLineMatches checks only the ticked quantity-0 lines", async () => {
  // One ticked line: the check runs with that line's listing id and its
  // answer becomes the result.
  const seen: number[][] = [];
  const check = async (_id: number, listingIds: number[]) => {
    seen.push(listingIds);
    return true;
  };
  await expect(
    anyNoQuantityLineMatches(7, [noQuantityLine(42)], check),
  ).resolves.toBe(true);
  expect(seen).toEqual([[42]]);

  // Two ticked lines: both listing ids pass through together.
  await expect(
    anyNoQuantityLineMatches(
      7,
      [noQuantityLine(42), noQuantityLine(43)],
      check,
    ),
  ).resolves.toBe(true);
  expect(seen[1]).toEqual([42, 43]);

  // No ticked line: the answer is false without calling the check.
  const booked = { ...noQuantityLine(42), noQuantity: false, quantity: 2 };
  let called = false;
  const spy = async (id: number, ids: number[]) => {
    called = true;
    return check(id, ids);
  };
  await expect(anyNoQuantityLineMatches(7, [booked], spy)).resolves.toBe(false);
  expect(called).toBe(false);
});

it("emailPendingForAdminLines flags only a booked line collecting email", () => {
  const { admin, none } = PENDING_NOTIFICATION;
  // A booked line whose listing collects an email owes the admin send.
  expect(
    emailPendingForAdminLines([
      { fields: storedListingFields("email"), isBooked: true },
    ]),
  ).toBe(admin);
  // A booked line without an email field owes nothing.
  expect(
    emailPendingForAdminLines([
      { fields: storedListingFields("phone"), isBooked: true },
    ]),
  ).toBe(none);
  // An unbooked line never owes a send, even when it collects an email.
  expect(
    emailPendingForAdminLines([
      { fields: storedListingFields("email"), isBooked: false },
    ]),
  ).toBe(none);
  // A line with no resolved listing fields owes nothing.
  expect(
    emailPendingForAdminLines([{ fields: undefined, isBooked: true }]),
  ).toBe(none);
});
