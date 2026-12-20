/** The JSON listing body's field rules exercised through PUT /api/admin/listings/:id:
 *  the undated date sentinel, the owner-only attribute message, and attribute option ids. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  managerSession,
  postJson,
  putJson,
  requestAs,
} from "#test-utils/api/admin-json.ts";
import { assertJson, expectApiError } from "#test-utils/assertions.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { describeWithAttributes } from "#test-utils/feature-suites.ts";

describeWithAttributes(
  "Admin API listing body field rules",
  { db: true },
  () => {
    it("an empty date stores the undated sentinel", async () => {
      const listing = await createTestListing({
        date: "2026-08-01T00:00",
        maxAttendees: 10,
        name: "Undated",
      });
      await assertJson<{ listing: { date: string } }>(
        putJson(`/api/admin/listings/${listing.id}`, {
          date: "",
          max_attendees: 10,
          name: "Undated",
        }),
        200,
        ({ listing: updated }) => {
          expect(updated.date).toBe("");
        },
      );
    });

    it("names the owner-only rule when a manager sends attribute options", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "Managed",
      });
      const session = await managerSession();
      await expectApiError(
        requestAs(session, `/api/admin/listings/${listing.id}`, {
          body: {
            attribute_option_ids: [7],
            max_attendees: 10,
            name: "Managed",
          },
          method: "PUT",
        }),
        400,
        "attribute_option_ids is owner-only",
      );
    });

    it("carries an owner's attribute option ids into the saved listing", async () => {
      const attr = await assertJson<{ attribute: { id: number } }>(
        postJson("/api/admin/attributes", { name: "Level", scope: "listing" }),
        201,
      );
      const opt = await assertJson<{
        attribute: { options: { id: number }[] };
      }>(
        postJson(`/api/admin/attributes/${attr.attribute.id}/options`, {
          text: "Beginner",
        }),
        201,
      );
      const optionId = opt.attribute.options[0]?.id;
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "Owner Options",
      });
      await assertJson<{ listing: { attribute_option_ids: number[] } }>(
        putJson(`/api/admin/listings/${listing.id}`, {
          attribute_option_ids: [optionId],
          max_attendees: 10,
          name: "Owner Options",
        }),
        200,
        ({ listing: updated }) => {
          expect(updated.attribute_option_ids).toEqual([optionId]);
        },
      );
    });

    it("names the field when an attribute id is not a positive integer", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "Bad Option",
      });
      await expectApiError(
        putJson(`/api/admin/listings/${listing.id}`, {
          attribute_option_ids: ["5"],
          max_attendees: 10,
          name: "Bad Option",
        }),
        400,
        "attribute_option_ids must contain only positive integer ids",
      );
    });
  },
);
