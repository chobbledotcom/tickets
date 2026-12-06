import { assert } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import {
  detailHtml,
  registerListingTemplateHooks,
} from "#test/ui/templates/admin/listings/helpers.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testAttendee, testListingWithCount } from "#test-utils/factories.ts";

describe("adminListingPage total revenue", () => {
  registerListingTemplateHooks();

  it("shows total revenue for paid listings", () => {
    const html = detailHtml(
      testListingWithCount({ attendeeCount: 2, unitPrice: 1000 }),
      {
        attendees: [
          testAttendee({ payment_id: "pi_test_1", price_paid: "1000" }),
          testAttendee({ id: 2, payment_id: "pi_test_2", price_paid: "2000" }),
        ],
      },
    );
    expectIncludesAll(html, ["Total Revenue", "£30"]);
  });

  it("does not show total revenue for free listings", () => {
    const html = detailHtml(
      testListingWithCount({ attendeeCount: 1, unitPrice: 0 }),
      { attendees: [testAttendee()] },
    );
    assert(!html.includes("Total Revenue"));
  });

  it("shows zero revenue for paid listing with no attendees", () => {
    const html = detailHtml(
      testListingWithCount({ attendeeCount: 0, unitPrice: 1000 }),
    );
    expectIncludesAll(html, ["Total Revenue", "£0"]);
  });
});
