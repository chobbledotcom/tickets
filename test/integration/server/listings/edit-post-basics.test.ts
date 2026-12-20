import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { getListingWithCount } from "#db/listings/records.ts";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import {
  submitListingEdit,
  submitOwnListingEdit,
} from "#test-utils/listing-submits.ts";
import { setupListingAndLogin } from "#test-utils/session.ts";

/** The boxes of an edit that renames nothing and moves to a new slug. */
const UPDATED_BOXES = {
  name: "Updated Listing",
  slug: "updated-listing",
  thankYouUrl: "https://example.com/updated",
};

const LISTING_SETUP = { maxAttendees: 100, thankYouUrl: "https://example.com" };

/** Save the signed-in owner's first listing under its own name and slug, plus
 *  the given boxes. */
const saveFirstListing = async (boxes: TestFormValues) => {
  const { listing } = await setupListingAndLogin(LISTING_SETUP);
  const { response } = await submitOwnListingEdit(listing, boxes);
  return { response, updated: await getListingWithCount(listing.id) };
};

describeWithEnv("server listings > edit post basics", { db: true }, () => {
  afterEach(() => {
    setDemoModeForTest(false);
  });

  describe("POST /admin/listing/:id/edit", () => {
    it("returns 404 for non-existent listing", async () => {
      const { response } = await submitListingEdit(999, UPDATED_BOXES);
      expect(response.status).toBe(404);
    });

    it("validates required fields", async () => {
      const { response } = await saveFirstListing({ name: "" });
      await expectHtmlResponse(response, 422, "Listing name is required");
    });

    it("refuses an edit without its revision before it changes the listing or its totals", async () => {
      const { response, updated } = await saveFirstListing({
        bookedQuantity: "12",
        maxAttendees: "200",
        reviewedItem: null,
        ticketsCount: "4",
      });
      await expectHtmlResponse(response, 409, "Open the latest version");
      expect(updated).toMatchObject({
        attendeeCount: 0,
        maxAttendees: 100,
        ticketsCount: 0,
      });
    });

    it("updates listing when authenticated", async () => {
      const { response, updated } = await saveFirstListing({
        maxAttendees: "200",
        maxQuantity: "5",
        thankYouUrl: "https://example.com/updated",
        unitPrice: "20.00",
      });
      await expectFlashRedirect(
        "/admin/listing/1",
        "Listing updated",
      )(response);
      expect([
        updated?.maxAttendees,
        updated?.thankYouUrl,
        updated?.unitPrice,
      ]).toEqual([200, "https://example.com/updated", 2000]);
    });

    it("updates listing running totals from the edit form", async () => {
      const { response, updated } = await saveFirstListing({
        bookedQuantity: "12",
        ticketsCount: "4",
      });
      expect(response.status).toBe(303);
      // income is no longer a column override — it's projected from the ledger,
      // so the form only edits the count aggregates now.
      expect([updated?.attendeeCount, updated?.ticketsCount]).toEqual([12, 4]);
    });

    it("rejects invalid listing running totals", async () => {
      const { response } = await saveFirstListing({
        bookedQuantity: "-1",
        ticketsCount: "4",
      });
      await expectHtmlResponse(
        response,
        422,
        "Total quantity ever must be 0 or greater",
      );
    });

    it("refuses a webhook URL when updating listing in demo mode", async () => {
      setDemoModeForTest(true);
      const { response, updated } = await saveFirstListing({
        maxAttendees: "200",
        webhookUrl: "https://example.com/new-webhook",
      });
      expect([response.status, updated?.maxAttendees]).toEqual([422, 100]);
    });
  });
});
