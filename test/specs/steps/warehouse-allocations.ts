import { expect } from "@std/expect";
import { t } from "#i18n";
import { formatDateLabel } from "#shared/date-labels.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  recordFacts,
  recordPanel,
  recordRows,
} from "#test/blackbox/record-pages.ts";
import { openAdminPage, scenarioBrowser } from "#test/specs/support/browser.ts";
import { organiserAddsBooking } from "#test/specs/support/by-hand.ts";
import { choicesOffered } from "#test/specs/support/form-controls/reading.ts";
import { putsOnSaleByTheDay } from "#test/specs/support/listings.ts";
import { openWarehouse } from "#test/specs/support/warehouse.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { cellText } from "#test-utils/test-browser/parsing.ts";
import { selectForm } from "#test-utils/test-browser/pressing.ts";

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
    const match = requireValue(
      recordRows(browser.page).find(({ cells }) =>
        cells.some((cell) => cellText(cell).includes(sku)),
      ),
      `The customer stock page does not show ${sku}`,
    );
    await browser.sendSelectedForm(selectForm(match.row, button), {});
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

const transferManualHoldFromCustomerTab = async (
  world: TicketsWorld,
  sku: string,
  customerName: string,
) => {
  const browser = await openCustomerStockTab(world, customerName);
  expect(browser.pageText).toContain(sku);
  await browser.clickLink(t("stock.allocation.transfer_hold_action"));
  expect(browser.pageText).toContain(sku);
  expect(browser.pageText).toContain(customerName);
  await browser.submitForm({}, t("stock.allocation.transfer_hold_confirm"));
};

Then(
  "customer {string} cannot ordinarily assign {string}",
  async function (this: TicketsWorld, customerName: string, sku: string) {
    const browser = await openCustomerStockTab(this, customerName);
    const hasSelect = browser.currentHtml.includes('name="stockItemId"');
    if (hasSelect) {
      const choices = choicesOffered(browser.currentHtml, "stockItemId");
      expect(choices.some(({ label }) => label.includes(sku))).toBe(false);
    }
    expect(browser.pageText).toContain(
      t("stock.allocation.manual_holds_heading"),
    );
    expect(browser.pageText).toContain(sku);
  },
);

When(
  "the owner tries to transfer the manual hold on {string} to customer {string}",
  function (this: TicketsWorld, sku: string, customerName: string) {
    return transferManualHoldFromCustomerTab(this, sku, customerName);
  },
);

When(
  "the owner transfers the manual hold on {string} to customer {string}",
  async function (this: TicketsWorld, sku: string, customerName: string) {
    await transferManualHoldFromCustomerTab(this, sku, customerName);
    expect(scenarioBrowser(this).pageText).toContain(
      t("stock.allocation.success.transferred"),
    );
  },
);

Then(
  "the transfer is refused for {string} and {string} stays manually held",
  async function (this: TicketsWorld, accessorySku: string, itemName: string) {
    expect(scenarioBrowser(this).pageText).toContain(accessorySku);
    const browser = await openWarehouse(this, itemName);
    expect(recordFacts(browser.page).Status).toBe("Reserved");
    expect(browser.pageText).toContain(t("stock.item.manual_hold_note"));
  },
);
