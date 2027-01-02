/** The admin JSON API's `min_quantity` body mapping (registry entry
 *  `minQuantity`): mapped on create when sent, omitted when absent (the
 *  column default of 1 applies at insert), and merged over the stored row on
 *  update so an absent field keeps the stored value. Split from the main
 *  api-listing-body suite to keep both under the ~400-line target. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  bodyToCreateInput,
  bodyToUpdateInput,
} from "#features/listings/api-body.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { testListingWithCount } from "#test-utils/factories.ts";

describeWithEnv("Admin API - listing min_quantity", { db: true }, () => {
  describe("bodyToCreateInput", () => {
    it("omits the field when the body is absent", async () => {
      // Absent means the stored default of 1 applies at insert; mapping a
      // key here would freeze today's default into every API create.
      const result = await withOwnerRole(() =>
        bodyToCreateInput({
          max_attendees: 10,
          name: "No Minimum",
        }),
      );

      expect(result.ok).toBe(true);
      if (result.ok) expect("minQuantity" in result.value).toBe(false);
    });
  });

  describe("bodyToUpdateInput", () => {
    it("keeps the stored value when the body omits it", async () => {
      const existing = testListingWithCount({
        maxAttendees: 10,
        minQuantity: 3,
        name: "Kept Minimum",
        slug: "kept-minimum",
      });

      const result = await withOwnerRole(() =>
        bodyToUpdateInput({ name: "Renamed" }, existing),
      );
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.minQuantity).toBe(3);
    });

    it("maps a submitted value over the stored one", async () => {
      const existing = testListingWithCount({
        maxAttendees: 10,
        maxQuantity: 5,
        minQuantity: 3,
        name: "New Minimum",
        slug: "new-minimum",
      });

      const result = await withOwnerRole(() =>
        bodyToUpdateInput({ min_quantity: 2 }, existing),
      );
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.minQuantity).toBe(2);
    });
  });
});
