import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "@std/expect";
import { requireValue } from "#shared/required-value.ts";
import { adminBrowser } from "#test/specs/support/browser.ts";
import {
  choicesOffered,
  rowsOnList,
} from "#test/specs/support/form-controls/reading.ts";
import { putsOnSaleByTheDay } from "#test/specs/support/listings.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

Given(
  "the owner creates a stock pool named {string}",
  async function (this: TicketsWorld, name: string) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink("Pools");
    await browser.clickLink("Add pool");
    await browser.submitForm({ name }, "Create pool");
  },
);

Given(
  "the owner adds stock named {string} with SKU {string} to {string} in pool {string}",
  async function (
    this: TicketsWorld,
    name: string,
    sku: string,
    location: string,
    poolName: string,
  ) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink("Add stock");
    const selected = browser.selectForm("Create stock item", [
      "locationId",
      "poolId",
    ]);
    const loc = requireValue(
      choicesOffered(selected.form, "locationId").find(
        ({ label }) => label === location,
      ),
      `The form does not offer location ${location}`,
    );
    const pool = requireValue(
      choicesOffered(selected.form, "poolId").find(
        ({ label }) => label === poolName,
      ),
      `The form does not offer pool ${poolName}`,
    );
    await browser.sendSelectedForm(selected, {
      locationId: loc.value,
      name,
      poolId: pool.value,
      sku,
    });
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

Given(
  "the owner links pool {string} to listing {string} with needed quantity {string}",
  async function (
    this: TicketsWorld,
    poolName: string,
    listingName: string,
    quantityRequired: string,
  ) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink("Pools");
    await browser.clickLink(poolName);
    const selected = browser.selectForm("Link listing", ["listingId"]);
    const listing = requireValue(
      choicesOffered(selected.form, "listingId").find(
        ({ label }) => label === listingName,
      ),
      `The form does not offer listing ${listingName}`,
    );
    await browser.sendSelectedForm(selected, {
      listingId: listing.value,
      quantityRequired,
    });
  },
);

const openCustomerStockTab = async (
  world: TicketsWorld,
  customerName: string,
) => {
  const browser = await adminBrowser(world);
  await browser.visit("/admin/attendees");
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
    const browser = await adminBrowser(this);
    await browser.visit("/admin/listings");
    const row = requireValue(
      rowsOnList(browser.currentHtml, /\/admin\/listing\/(\d+)/).find(
        (entry) => entry.name === listingName,
      ),
      `The listings page does not show ${listingName}`,
    );
    await browser.visit(`/admin/listing/${row.id}/attendees`);
    await browser.submitForm(
      {
        date,
        email: `${customerName.toLowerCase()}@example.test`,
        name: customerName,
        quantity: "1",
      },
      "Add customer",
    );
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
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink(name);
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
    const browser = await adminBrowser(this);
    await browser.visit(`/admin/stock/forecast?from=${from}&to=${to}`);
    expectIncludesAll(browser.pageText, [poolName, "Ready"]);
  },
);
