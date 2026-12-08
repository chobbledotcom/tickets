import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  registerListingTemplateHooks,
  renderListingDetail,
} from "#test/ui/templates/admin/listings/helpers.ts";
import { expectExcludesAll } from "#test-utils/assertions/absent.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testListingWithCount } from "#test-utils/factories.ts";

/** Render the listing overview record sheet for one listing, roster trimmed away. */
const detailRows = (listing: Parameters<typeof testListingWithCount>[0]) => {
  const html = renderListingDetail({
    allowedDomain: "localhost",
    attendees: [],
    listing: testListingWithCount(listing),
  });
  const start = html.indexOf('<div class="record-sheet listing-record">');
  const rosterStart = html.indexOf('<div class="page-regions">', start);
  return html.slice(start, rosterStart === -1 ? undefined : rosterStart);
};

describe("listing details table copy rows", () => {
  registerListingTemplateHooks();

  it("a priced listing shows its price and pay-more range", () => {
    const rows = detailRows({
      canPayMore: true,
      maxPrice: 2000,
      unitPrice: 1500,
    });
    expectIncludesAll(rows, ["<dt>Price</dt>", "£15", "pay more: £15–£20"]);
  });

  it("pay-more without headroom names the enabled state", () => {
    const rows = detailRows({
      canPayMore: true,
      maxPrice: 1000,
      unitPrice: 1000,
    });
    expectIncludesAll(rows, ["£10", "pay more enabled"]);
  });

  it("a free listing without pay-more says Free, with no suffix", () => {
    const rows = detailRows({ canPayMore: false, unitPrice: 0 });
    assertStringIncludes(rows, '<div class="stat-value">Free</div>');
    assert(!rows.includes("pay more"));
  });

  it("one minor unit is a price, not Free", () => {
    const rows = detailRows({ unitPrice: 1 });
    assert(!rows.includes('<div class="stat-value">Free</div>'));
  });

  it("a customisable-days listing prices each offered day count", () => {
    const rows = detailRows({
      customisableDays: true,
      dayPrices: { 1: 1000, 3: 2500 },
      durationDays: 4,
      listingType: "daily",
    });
    // The chooser sentence and the price list share one space.
    expectIncludesAll(rows, [
      "Visitors choose 1–4 days. <span>1 day: £10",
      "1 day: £10, 3 days: £25",
    ]);
  });

  it("one offered day count still prices it", () => {
    const rows = detailRows({
      customisableDays: true,
      dayPrices: { 1: 1200 },
      listingType: "daily",
    });
    assertStringIncludes(rows, "<span>1 day: £12</span>");
  });

  it("customisable days with no day prices says so", () => {
    const rows = detailRows({
      customisableDays: true,
      dayPrices: {},
      listingType: "daily",
    });
    assertStringIncludes(rows, "No day prices set");
  });

  it("a daily listing's schedule rows name the window and duration", () => {
    const rows = detailRows({
      bookableDays: ["Monday", "Tuesday"],
      durationDays: 3,
      listingType: "daily",
      maximumDaysAfter: 10,
      minimumDaysBefore: 2,
    });
    expectIncludesAll(rows, [
      "<dt>Listing Type</dt><dd>Daily</dd>",
      "<dt>Bookable Days</dt>",
      "Monday, Tuesday",
      "<dt>Booking Window</dt>",
      "2 to 10 days from today",
      "<dt>Booking duration</dt>",
      "<dd>3 day(s)</dd>",
    ]);
  });

  it("an unlimited booking window says unlimited", () => {
    const rows = detailRows({
      listingType: "daily",
      maximumDaysAfter: 0,
      minimumDaysBefore: 0,
    });
    assertStringIncludes(rows, "0 to unlimited days from today");
  });

  it("renewal, non-transferable, and hidden rows render their facts", () => {
    const rows = detailRows({
      hidden: true,
      monthsPerUnit: 1,
      nonTransferable: true,
    });
    expectIncludesAll(rows, [
      "<dt>Renewal</dt>",
      "<dd>1 month(s) per item</dd>",
      "<dt>Non-Transferable</dt>",
      "<dd>Yes — ID verification required at entry</dd>",
      "<dt>Hidden</dt>",
      "<dd>Yes — not shown in public listings list</dd>",
    ]);
  });

  it("a child shows no public link or embed rows", () => {
    const child = detailRows({});
    assertStringIncludes(child, 'id="embed-toggle-1"');

    const suppressedChild = renderListingDetail({
      allowedDomain: "localhost",
      attendees: [],
      listing: testListingWithCount({ id: 12 }),
      publicPage: "child",
    });
    assertStringIncludes(
      suppressedChild,
      "offered as a child of another listing",
    );
    expectExcludesAll(suppressedChild, [
      'id="embed-toggle-12"',
      'id="embed-script-12"',
      'id="embed-iframe-12"',
    ]);
  });

  it("an inactive listing names its switched-off page instead of the links", () => {
    const inactive = renderListingDetail({
      allowedDomain: "localhost",
      attendees: [],
      listing: testListingWithCount({ id: 12 }),
      publicPage: "inactive",
    });
    assertStringIncludes(inactive, "This listing is inactive");
    expectExcludesAll(inactive, [
      'id="embed-toggle-12"',
      'id="embed-script-12"',
      'id="embed-iframe-12"',
    ]);
  });

  it("the public url row toggles the embed inputs beside the link", () => {
    const rows = detailRows({ id: 30 });
    expectIncludesAll(rows, [
      '<label class="small-action" for="embed-toggle-30">Embed</label>',
      'class="visually-hidden embed-toggle" id="embed-toggle-30" type="checkbox"',
      'id="embed-script-30"',
      'id="embed-iframe-30"',
    ]);
  });

  it("thank-you and webhook urls become copyable rows when present", () => {
    const rows = detailRows({
      location: "The Old Mill",
      thankYouUrl: "https://example.com/thanks",
      webhookUrl: "https://example.com/hook",
    });
    expectIncludesAll(rows, [
      "<dt>Location</dt><dd>The Old Mill</dd>",
      'for="thank-you-url-1">Thank You URL</label>',
      'value="https://example.com/thanks"',
      'for="webhook-url-1">Webhook URL</label>',
      'value="https://example.com/hook"',
      // The embed rows carry the class the embed toggle styles live on.
      '<tr class="embed-code-row"><th>',
    ]);
    expect((rows.match(/class="embed-code-row"/g) ?? []).length).toBe(2);
  });

  it("omitted thank-you and webhook urls leave no empty rows", () => {
    const rows = detailRows({ date: "", thankYouUrl: "", webhookUrl: "" });
    // With no date and no location, neither conditional row renders.
    expectExcludesAll(rows, [
      "Thank You URL",
      "Webhook URL",
      "<dt>Listing Date</dt>",
      "<dt>Location</dt>",
    ]);
  });

  it("the rail identity header names the listing", () => {
    const rows = detailRows({ name: "Duo Column Camp" });
    assertStringIncludes(
      rows,
      '<div class="record-sheet-identity"><h2>Duo Column Camp</h2></div>',
    );
  });
});
