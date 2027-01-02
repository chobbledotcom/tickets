/** The JSON body's field rules that only a direct parser call can pin: the
 *  undated date sentinel, the owner-only attribute message, and the attribute
 *  id array an owner sends. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { bodyToUpdateInput } from "#features/listings/api-body.ts";
import { ensureAdminSurface } from "#shared/admin-surface/context.ts";
import { refusalText } from "#shared/param-faults.ts";
import { testListingWithCount } from "#test-utils/factories.ts";
import { describeWithAttributes } from "#test-utils/feature-suites.ts";

describeWithAttributes(
  "Admin API listing body field rules",
  { db: true },
  () => {
    it("an empty date stores the undated sentinel", async () => {
      const result = await ensureAdminSurface("owner", () =>
        bodyToUpdateInput(
          { date: "", max_attendees: 10, name: "Undated" },
          testListingWithCount({
            date: "2026-08-01T00:00:00.000Z",
            maxAttendees: 10,
            name: "Undated",
          }),
        ),
      );

      if (!result.ok) throw new Error(refusalText(result.error));
      expect(result.value.date).toBe("");
    });

    it("names the owner-only rule when a manager sends attribute options", async () => {
      const result = await ensureAdminSurface("manager", () =>
        bodyToUpdateInput(
          { attribute_option_ids: [7], max_attendees: 10, name: "Managed" },
          testListingWithCount({ maxAttendees: 10, name: "Managed" }),
        ),
      );

      expect(result).toEqual({
        error: "attribute_option_ids is owner-only",
        ok: false,
      });
    });

    it("carries an owner's attribute option ids into the update input", async () => {
      const result = await ensureAdminSurface("owner", () =>
        bodyToUpdateInput(
          {
            attribute_option_ids: [7, 9],
            max_attendees: 10,
            name: "Owner Options",
          },
          testListingWithCount({ maxAttendees: 10, name: "Owner Options" }),
        ),
      );

      if (!result.ok) throw new Error(refusalText(result.error));
      expect(result.value.attributeOptionIds).toEqual([7, 9]);
    });

    it("names the field when an attribute id is not a positive integer", async () => {
      const result = await ensureAdminSurface("owner", () =>
        bodyToUpdateInput(
          {
            attribute_option_ids: ["5"],
            max_attendees: 10,
            name: "Bad Option",
          },
          testListingWithCount({ maxAttendees: 10, name: "Bad Option" }),
        ),
      );

      expect(result).toEqual({
        error: "attribute_option_ids must contain only positive integer ids",
        ok: false,
      });
    });
  },
);
