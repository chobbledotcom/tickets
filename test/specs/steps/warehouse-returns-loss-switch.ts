import { expect } from "@std/expect";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import {
  assignFromCustomerTab,
  openCustomerStockTab,
} from "#test/specs/steps/warehouse-allocations.ts";
import { openAdminPage, scenarioBrowser } from "#test/specs/support/browser.ts";
import { ownerChoosesFeature } from "#test/specs/support/features.ts";
import { choicesOffered } from "#test/specs/support/form-controls/reading.ts";
import { openWarehouse } from "#test/specs/support/warehouse.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";

const submitChosenLocation = async (
  browser: Awaited<ReturnType<typeof openWarehouse>>,
  button: string,
  locationPath: string,
  extraFields: Record<string, string> = {},
) => {
  const selected = browser.selectForm(button, ["locationId"]);
  const location = requireValue(
    choicesOffered(selected.form, "locationId").find(
      ({ label }) => label === locationPath,
    ),
    `No location option for ${locationPath}`,
  );
  await browser.sendSelectedForm(selected, {
    ...extraFields,
    locationId: location.value,
  });
};

Given(
  "the owner adds bulk stock named {string} with SKU {string} quantity {string} and weight {string} grams to {string}",
  async function (
    this: TicketsWorld,
    name: string,
    sku: string,
    quantity: string,
    weightG: string,
    locationPath: string,
  ) {
    const browser = await openWarehouse(this, "Add stock");
    await submitChosenLocation(
      browser,
      t("stock.item.add.submit"),
      locationPath,
      { name, quantity, sku, trackingMode: "bulk", weightG },
    );
  },
);

Given(
  "the owner checks out {string} of {string} now for customer {string}",
  async function (
    this: TicketsWorld,
    quantity: string,
    sku: string,
    customerName: string,
  ) {
    await assignFromCustomerTab(
      this,
      sku,
      customerName,
      t("stock.allocation.checkout_now_action"),
      "checked_out",
      quantity,
    );
  },
);

Given(
  "the owner reserves {string} of {string} for customer {string}",
  async function (
    this: TicketsWorld,
    quantity: string,
    sku: string,
    customerName: string,
  ) {
    await assignFromCustomerTab(
      this,
      sku,
      customerName,
      t("stock.allocation.reserve_action"),
      "reserved",
      quantity,
    );
  },
);

When(
  "the owner moves stock item {string} to bin {string}",
  async function (this: TicketsWorld, itemName: string, locationPath: string) {
    const browser = await openWarehouse(this, itemName);
    await browser.clickLink("Edit");
    await submitChosenLocation(browser, t("common.save_changes"), locationPath);
  },
);

Then(
  "warehouse bin {string} shows {string} as {string} with a {string} action",
  async function (
    this: TicketsWorld,
    binName: string,
    totalText: string,
    limitText: string,
    actionText: string,
  ) {
    const browser = await openWarehouse(this, "Locations", binName);
    expectIncludesAll(browser.pageText, [totalText, limitText, actionText]);
  },
);

When(
  "the owner opens mark lost for {string} on customer {string}",
  async function (this: TicketsWorld, _sku: string, customerName: string) {
    const browser = await openCustomerStockTab(this, customerName);
    await browser.clickLink(t("stock.allocation.event.mark_lost"));
  },
);

Then(
  "the mark-lost preview lists {string} under upcoming shortages and {string} under past unresolved reservations",
  function (this: TicketsWorld, futureCustomer: string, pastCustomer: string) {
    const text = scenarioBrowser(this).pageText;
    const upcomingIdx = text.indexOf(
      t("stock.allocation.mark_lost_upcoming_heading"),
    );
    const pastIdx = text.indexOf(t("stock.allocation.mark_lost_past_heading"));
    const futureOrderIdx = text.indexOf(futureCustomer);
    const pastOrderIdx = text.indexOf(pastCustomer);
    expect(upcomingIdx).toBeGreaterThan(-1);
    expect(pastIdx).toBeGreaterThan(upcomingIdx);
    expect(futureOrderIdx).toBeGreaterThan(upcomingIdx);
    expect(futureOrderIdx).toBeLessThan(pastIdx);
    expect(pastOrderIdx).toBeGreaterThan(pastIdx);
  },
);

When(
  "the owner confirms marking the stock lost",
  async function (this: TicketsWorld) {
    await scenarioBrowser(this).submitForm(
      {},
      t("stock.allocation.mark_lost_button"),
    );
  },
);

Then(
  "the page warns of an upcoming shortage of {string} on {string}",
  function (this: TicketsWorld, count: string, sku: string) {
    expect(scenarioBrowser(this).pageText).toContain(
      t("stock.allocation.warning.bulk_future_shortage", {
        count: Number(count),
        sku,
      }),
    );
  },
);

Then(
  "the Warehouse feature page blocks disabling and lists customer {string}",
  async function (this: TicketsWorld, customerName: string) {
    const browser = await openAdminPage(this, "/admin/features/warehouse");
    expectIncludesAll(browser.pageText, [
      t("features.warehouse.in_use_help"),
      customerName,
    ]);
  },
);

When(
  "the owner disables {string} on its feature page",
  async function (this: TicketsWorld, feature: string) {
    await ownerChoosesFeature(false)(this, feature);
  },
);

Then(
  "the {string} feature is disabled and hidden from the admin menu",
  function (this: TicketsWorld, feature: string) {
    const browser = scenarioBrowser(this);
    expect(browser.pageText).toContain(
      t("features.disabled_success", { feature }),
    );
    expect(browser.currentHtml).not.toContain('href="/admin/stock/items"');
  },
);
