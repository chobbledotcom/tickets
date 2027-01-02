import { expect } from "@std/expect";
import { addDays } from "#shared/dates/index.ts";
import { requireValue } from "#shared/required-value.ts";
import { todayDateInTz } from "#shared/timezone/index.ts";
import {
  adminBrowser,
  scenarioBrowser,
  withAdminPage,
} from "#test/specs/support/browser.ts";
import { listingNamed } from "#test/specs/support/listings.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { attendeeLineIndex } from "#test-utils/assertions.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";

Given(
  "the organiser books {string} on the {word} in {int} day(s)",
  async function (
    this: TicketsWorld,
    customer: string,
    listingName: string,
    offset: number,
  ) {
    const listing = listingNamed(this, listingName);
    const today = todayDateInTz("UTC");
    const startDate = addDays(today, offset);
    await withAdminPage(this, "/admin/attendees/new", async (browser) => {
      const index = requireValue(
        attendeeLineIndex(browser.currentHtml, listing.id),
        `The new customer form does not offer ${listingName}`,
      );
      await browser.submitForm(
        {
          dayCount: "1",
          email: `${customer.toLowerCase().replace(/\s+/g, ".")}@example.com`,
          name: customer,
          startDate,
          [`qty${index}`]: "1",
        },
        "Create Customer",
      );
      expect(browser.currentUrl).toMatch(/\/admin\/attendees\/\d+/);
    });
  },
);

When(
  "the owner opens Stock for {string}",
  async function (this: TicketsWorld, name: string) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Customers");
    await browser.clickLink(name);
    await browser.clickLink("Stock");
  },
);

Then(
  "the loss preview shows {string} under upcoming shortages",
  function (this: TicketsWorld, customer: string) {
    const text = scenarioBrowser(this).pageText;
    const upcoming = text.indexOf("Upcoming shortages");
    const customerIndex = text.indexOf(customer);
    const past = text.indexOf("Past unresolved reservations");
    expect(upcoming).toBeGreaterThanOrEqual(0);
    expect(customerIndex).toBeGreaterThan(upcoming);
    if (past >= 0) expect(customerIndex).toBeLessThan(past);
  },
);

When(
  "the owner confirms marking the stock lost",
  async function (this: TicketsWorld) {
    await scenarioBrowser(this).submitForm({}, "Confirm mark lost");
  },
);

Then(
  "the Stock tab warns of an upcoming shortage of {int} on {string}",
  function (this: TicketsWorld, count: number, sku: string) {
    expect(scenarioBrowser(this).pageText).toContain(
      `Warning: ${sku} is now short by ${count} on upcoming dates.`,
    );
  },
);

Then(
  "the stock list shows {string} with quantity {int}",
  async function (this: TicketsWorld, name: string, quantity: number) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    const text = browser.pageText;
    expect(text).toContain(name);
    expect(text).toContain(`${quantity} total`);
  },
);
