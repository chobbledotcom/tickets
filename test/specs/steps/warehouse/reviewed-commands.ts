import { expect } from "@std/expect";
import { lazyRef } from "#fp";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { recordRows } from "#test/blackbox/record-pages.ts";
import { boxText } from "#test/blackbox/settings.ts";
import { openAdminPage, scenarioBrowser } from "#test/specs/support/browser.ts";
import { ownerChoosesFeature } from "#test/specs/support/features.ts";
import { choicesOffered } from "#test/specs/support/form-controls/reading.ts";
import { openWarehouse } from "#test/specs/support/warehouse.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { cellText } from "#test-utils/test-browser/parsing.ts";
import type { SelectedForm } from "#test-utils/test-browser/pressing.ts";

const [heldStockForm, setHeldStockForm] = lazyRef<SelectedForm | null>(
  () => null,
);
const [heldEditForm, setHeldEditForm] = lazyRef<SelectedForm | null>(
  () => null,
);
const [reviewedStockForm, setReviewedStockForm] = lazyRef<SelectedForm | null>(
  () => null,
);

const openCustomerTab = async (
  world: TicketsWorld,
  customerName: string,
  tab: "Edit" | "Stock",
) => {
  const browser = await openAdminPage(world, "/admin/attendees");
  await browser.clickLink(customerName);
  await browser.clickLink(tab);
  return browser;
};

const choiceBySku = (form: Element, sku: string): string =>
  requireValue(
    choicesOffered(form, "stockItemId").find(({ label }) =>
      label.includes(sku),
    ),
    `The stock picker does not offer ${sku}`,
  ).value;

When(
  "the owner opens customer {string} Stock tab and keeps the assignment form",
  async function (this: TicketsWorld, customerName: string) {
    const browser = await openCustomerTab(this, customerName, "Stock");
    setHeldStockForm(
      browser.selectForm(t("stock.allocation.reserve_action"), ["stockItemId"]),
    );
  },
);

When(
  "another staff member moves customer {string} to {string}",
  async function (this: TicketsWorld, customerName: string, date: string) {
    const browser = await openCustomerTab(this, customerName, "Edit");
    await browser.submitForm({ startDate: date }, t("attendee_form.save"));
  },
);

When(
  "the owner submits the held assignment form for {string} of {string}",
  async function (this: TicketsWorld, quantity: string, sku: string) {
    const form = requireValue(heldStockForm(), "No Stock form was held");
    const browser = scenarioBrowser(this);
    await browser.sendSelectedForm(form, {
      quantity,
      status: "reserved",
      stockItemId: choiceBySku(form.form, sku),
    });
    setReviewedStockForm(
      browser.selectForm(t("stock.allocation.reserve_action"), ["stockItemId"]),
    );
  },
);

Then(
  "the stale assignment is refused showing {string} and {string} with quantity {string} kept and no stock assigned",
  function (
    this: TicketsWorld,
    oldDate: string,
    newDate: string,
    quantity: string,
  ) {
    const browser = scenarioBrowser(this);
    expectIncludesAll(browser.pageText, [
      oldDate,
      newDate,
      t("stock.allocation.none_for_line"),
    ]);
    expect(boxText(browser.currentHtml, "quantity")).toBe(quantity);
  },
);

When(
  "the owner submits the reviewed assignment form for {string} of {string} twice",
  async function (this: TicketsWorld, quantity: string, sku: string) {
    const form = requireValue(reviewedStockForm(), "No reviewed Stock form");
    const fields = {
      quantity,
      status: "reserved",
      stockItemId: choiceBySku(form.form, sku),
    };
    const browser = scenarioBrowser(this);
    await browser.sendSelectedForm(form, fields);
    await browser.sendSelectedForm(form, fields);
  },
);

Then(
  "customer {string} has exactly {string} of {string} assigned",
  async function (
    this: TicketsWorld,
    customerName: string,
    quantity: string,
    sku: string,
  ) {
    const browser = await openCustomerTab(this, customerName, "Stock");
    const matching = recordRows(browser.page).filter(
      ({ cells, row }) =>
        cells.some((cell) => cellText(cell).includes(sku)) &&
        row.querySelector("form") !== null,
    );
    expect(matching).toHaveLength(1);
    const cells = matching[0]?.cells.map(cellText) ?? [];
    expect(cells).toContain(quantity);
  },
);

Given(
  "the owner removes empty warehouse bin {string} and disables {string}",
  async function (this: TicketsWorld, binName: string, feature: string) {
    const browser = await openWarehouse(this, "Locations", binName);
    await browser.submitForm({}, t("stock.location.event.retire"));
    await browser.clickLink("Actions");
    await browser.clickLink(t("stock.location.delete.heading"));
    await browser.submitForm(
      { confirmIdentifier: binName },
      t("stock.location.delete.submit"),
    );
    await ownerChoosesFeature(false)(this, feature);
  },
);

When(
  "the owner opens customer {string} Edit tab and keeps the edit form",
  async function (this: TicketsWorld, customerName: string) {
    const browser = await openCustomerTab(this, customerName, "Edit");
    setHeldEditForm(browser.selectForm(t("attendee_form.save")));
  },
);

When(
  "another staff member changes customer {string} quantity to {string}",
  async function (this: TicketsWorld, customerName: string, quantity: string) {
    const browser = await openCustomerTab(this, customerName, "Edit");
    await browser.submitForm({ qty0: quantity }, t("attendee_form.save"));
  },
);

When(
  "the owner submits the held edit form changing quantity to {string}",
  async function (this: TicketsWorld, quantity: string) {
    const form = requireValue(heldEditForm(), "No Edit form was held");
    await scenarioBrowser(this).sendSelectedForm(form, { qty0: quantity });
  },
);

Then(
  "the stale edit is refused showing current quantity {string} and retaining proposed quantity {string}",
  function (this: TicketsWorld, currentQty: string, proposedQty: string) {
    const browser = scenarioBrowser(this);
    expectIncludesAll(browser.pageText, [
      t("error.booking_changed"),
      currentQty,
    ]);
    expect(boxText(browser.currentHtml, "qty0")).toBe(proposedQty);
  },
);

When(
  "the owner saves the reviewed edit form",
  async function (this: TicketsWorld) {
    await scenarioBrowser(this).submitForm({}, t("attendee_form.save"));
  },
);

Then(
  "customer {string} has quantity {string} on the Edit tab",
  async function (this: TicketsWorld, customerName: string, quantity: string) {
    const browser = await openCustomerTab(this, customerName, "Edit");
    expect(boxText(browser.currentHtml, "qty0")).toBe(quantity);
  },
);
