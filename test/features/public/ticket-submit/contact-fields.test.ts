/**
 * Direct tests for the contact fields at form parse: a paid order without its
 * email gets a field error, and a valid form keeps the values the form
 * carries.
 */

import { assertInstanceOf } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { validateTicketFields } from "#routes/public/ticket-submit/parse.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { quantityForm, ticketContext } from "#test-utils/ticket-ctx.ts";

const paidContact = async (fields: Record<string, string>) => {
  const listing = await createTestListing({ fields: "email" });
  const ctx = await ticketContext([listing.id]);
  const form = quantityForm(
    { [listing.id]: 1 },
    {},
    { name: "Buyer", ...fields },
  );
  return validateTicketFields(form, ctx, true);
};

describeWithEnv("ticket-submit parse", { db: true }, () => {
  describe("validateTicketFields", () => {
    it("refuses a paid order without an email address", async () => {
      const result = await paidContact({});
      assertInstanceOf(result, Response);
      await expectFormError(result, "Email is required");
    });

    it("keeps the contact values the form carries", async () => {
      const result = await paidContact({ email: "buyer@example.com" });
      expect(result).not.toBeInstanceOf(Response);
      if (result instanceof Response) return;
      expect(result.email).toBe("buyer@example.com");
      expect(result.name).toBe("Buyer");
    });
  });
});
