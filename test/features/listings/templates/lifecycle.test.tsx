import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import {
  adminDeactivateListingPage,
  adminListingDeletePage,
  adminReactivateListingPage,
} from "#features/listings/lifecycle.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testListingWithCount } from "#test-utils/factories.ts";

const listing = testListingWithCount({
  attendeeCount: 3,
  id: 7,
  name: "Summer Camp & Fun",
});

describe("listing lifecycle confirm pages", () => {
  beforeAll(setupAdminPageTest);

  it("delete page renders the warning, prompt, and dangerous submit", () => {
    const html = withOwnerRole(() => adminListingDeletePage(listing));

    expectIncludesAll(html, [
      'action="/admin/listing/7/delete"',
      "<strong>Warning:</strong> This permanently deletes the listing",
      "Its 3 customer(s) will be unlinked",
      "To delete this listing, type its name &quot;Summer Camp &amp; Fun&quot; into the box below:",
      'name="confirmIdentifier" placeholder="Summer Camp &amp; Fun" required',
      '<button class="danger" type="submit">',
      "/icons.svg#trash-2",
      "Delete Listing",
      "<title>Delete: Summer Camp &amp; Fun",
      // Confirm pages live under the Home nav, not a section's.
      '<a class="active" href="/admin/"',
    ]);
  });

  it("delete page renders a rejected-submit error", () => {
    const html = withOwnerRole(() =>
      adminListingDeletePage(listing, "Listing name does not match."),
    );

    assertStringIncludes(html, "Listing name does not match.");
  });

  it("deactivate page lists every effect with the dangerous submit", () => {
    const html = withOwnerRole(() => adminDeactivateListingPage(listing));

    expectIncludesAll(html, [
      'action="/admin/listing/7/deactivate"',
      "<strong>Warning:</strong> Deactivating this listing will:",
      "<li>Return a 404 error on the public listing page</li>",
      "<li>Prevent new sales</li>",
      "<li>Reject any pending payments</li>",
      "<p>Existing customers will not be affected.</p>",
      "To deactivate this listing, type its name &quot;Summer Camp &amp; Fun&quot; into the box below:",
      'name="confirmIdentifier" placeholder="Summer Camp &amp; Fun" required',
      '<button class="danger" type="submit">',
      "Deactivate Listing",
      "<title>Deactivate: Summer Camp &amp; Fun",
    ]);
  });

  it("reactivate page explains the effect with a non-dangerous submit", () => {
    const html = withOwnerRole(() => adminReactivateListingPage(listing));

    expectIncludesAll(html, [
      'action="/admin/listing/7/reactivate"',
      "<p>Reactivating this listing will make it available for sale again.</p>",
      "<p>The public listing page will be accessible and new customers can buy.</p>",
      "To reactivate this listing, type its name &quot;Summer Camp &amp; Fun&quot; into the box below:",
      'name="confirmIdentifier" placeholder="Summer Camp &amp; Fun" required',
    ]);
    assert(!html.includes('<button class="danger" type="submit">'));
    expectIncludesAll(html, [
      "/icons.svg#check",
      "Reactivate Listing",
      "<title>Reactivate: Summer Camp &amp; Fun",
    ]);
  });
});
