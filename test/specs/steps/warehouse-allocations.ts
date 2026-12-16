import { expect } from "@std/expect";
import { formatDateLabel } from "#shared/date-labels.ts";
import { requireValue } from "#shared/required-value.ts";
import { recordPanel, recordRows } from "#test/blackbox/record-pages.ts";
import { openAdminPage } from "#test/specs/support/browser.ts";
import { organiserAddsBooking } from "#test/specs/support/by-hand.ts";
import { choicesOffered } from "#test/specs/support/form-controls/reading.ts";
import { putsOnSaleByTheDay } from "#test/specs/support/listings.ts";
import { openWarehouse } from "#test/specs/support/warehouse.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { cellText } from "#test-utils/test-browser/parsing.ts";

Given(
  "the owner creates a stock pool named {string}",
  async function (this: TicketsWorld, name: string) {
    const browser = await openWarehouse(this, "Pools", "Add pool");
    await browser.submitForm({ name }, "Create pool");
  },
);

Given(
  "the owner adds a daily hire listing named {string}",
  async function (this: TicketsWorld, name: string) {
    await putsOnSaleByTheDay(this, name, {
      maxAttendees: 10,
      maxQuantity: 5,
    });
  },
);

const openCustomerStockTab = async (
  world: TicketsWorld,
  customerName: string,
) => {
  const browser = await openAdminPage(world, "/admin/attendees");
  await browser.clickLink(customerName);
  await browser.clickLink("Stock");
  return browser;
};

Given(
  "the owner records a daily booking on {string} for {string} on {string}",
  async function (
    this: TicketsWorld,
    listingName: string,
    customerName: string,
    date: string,
  ) {
    await organiserAddsBooking(this, listingName, {
      day: date,
      email: `${customerName.toLowerCase()}@example.test`,
      who: customerName,
    });
  },
);

When(
  "the owner reserves {string} for customer {string}",
  async function (this: TicketsWorld, sku: string, customerName: string) {
    const browser = await openCustomerStockTab(this, customerName);
    const selected = browser.selectForm("Reserve", ["stockItemId"]);
    const item = requireValue(
      choicesOffered(selected.form, "stockItemId").find(({ label }) =>
        label.includes(sku),
      ),
      `The stock picker does not offer ${sku}`,
    );
    await browser.sendSelectedForm(selected, {
      quantity: "1",
      status: "reserved",
      stockItemId: item.value,
    });
  },
);

When(
  "the owner moves {string} on customer {string} with {string}",
  async function (
    this: TicketsWorld,
    sku: string,
    customerName: string,
    button: string,
  ) {
    const browser = await openCustomerStockTab(this, customerName);
    expect(browser.pageText).toContain(sku);
    await browser.submitForm({}, button);
  },
);

When(
  "the owner opens stock item {string}",
  async function (this: TicketsWorld, name: string) {
    await openWarehouse(this, name);
  },
);

Then(
  "the stock forecast from {string} to {string} shows {string} ready on both days",
  async function (
    this: TicketsWorld,
    from: string,
    to: string,
    poolName: string,
  ) {
    const browser = await openAdminPage(
      this,
      `/admin/stock/forecast?from=${from}&to=${to}`,
    );
    for (const day of [from, to]) {
      const panel = recordPanel(browser.page, formatDateLabel(day));
      const rows = recordRows(panel).map(({ cells }) => cells.map(cellText));
      expect(rows.find(([name]) => name === poolName)?.at(-1), day).toBe(
        "Ready",
      );
    }
  },
);
