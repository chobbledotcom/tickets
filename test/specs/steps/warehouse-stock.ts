import { type DataTable, Given, Then, When } from "@cucumber/cucumber";
import { expect } from "@std/expect";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { adminBrowser, scenarioBrowser } from "#test/specs/support/browser.ts";
import {
  choicesOffered,
  rowsOnList,
} from "#test/specs/support/form-controls/reading.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

const stockRowCells = (row: HTMLTableRowElement) =>
  Array.from(row.children, (cell) => cell.textContent);

const createWarehouseBin = async (
  world: TicketsWorld,
  name: string,
  extra: Record<string, string> = {},
) => {
  const browser = await adminBrowser(world);
  await browser.clickLink("Warehouse");
  await browser.clickLink("Locations");
  await browser.clickLink("Add location");
  await browser.submitForm(
    { code: name, kind: "bin", name, ...extra },
    "Create location",
  );
};

Given(
  "the owner creates a warehouse bin named {string}",
  function (this: TicketsWorld, name: string) {
    return createWarehouseBin(this, name);
  },
);

const addStockInWarehouse = async (
  world: TicketsWorld,
  location: string,
  fields: Record<string, string>,
) => {
  const browser = await adminBrowser(world);
  await browser.clickLink("Warehouse");
  await browser.clickLink("Add stock");
  const selected = browser.selectForm("Create stock item", ["locationId"]);
  const choice = requireValue(
    choicesOffered(selected.form, "locationId").find(
      ({ label }) => label === location,
    ),
    `The form does not offer ${location}`,
  );
  await browser.sendSelectedForm(selected, {
    locationId: choice.value,
    ...fields,
  });
};

When(
  "the owner adds stock named {string} with SKU {string} to {string}",
  function (this: TicketsWorld, name: string, sku: string, location: string) {
    return addStockInWarehouse(this, location, { name, sku });
  },
);

Then(
  "the stock list shows {string} with SKU {string} in {string}",
  async function (
    this: TicketsWorld,
    name: string,
    sku: string,
    location: string,
  ) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    const row = requireValue(
      rowsOnList(browser.page, /\/admin\/stock\/items\/(\d+)/).find(
        (entry) => entry.name === name,
      ),
      `The stock list does not show ${name}`,
    );
    expect(stockRowCells(row.element)).toEqual(
      expect.arrayContaining([sku, location, "—"]),
    );
  },
);

When(
  "the owner tries to retire the location {string}",
  async function (this: TicketsWorld, name: string) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink("Locations");
    await browser.clickLink(name);
    await browser.submitForm({}, "Retire");
  },
);

Then(
  "the location is still In use and the page says why it cannot retire",
  function (this: TicketsWorld) {
    const browser = scenarioBrowser(this);
    expect(browser.currentHtml).toContain("<h2>Status</h2><p>In use</p>");
    expect(browser.pageText).toContain(
      "This location still has locations or stock inside it.",
    );
  },
);

When(
  "the owner changes the status of {string} with {string}",
  async function (this: TicketsWorld, name: string, button: string) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink(name);
    await browser.submitForm({}, button);
  },
);

Then(
  "{string} has status {string} and its history records {string} to {string} then {string} to {string}",
  async function (
    this: TicketsWorld,
    name: string,
    status: string,
    firstFrom: string,
    firstTo: string,
    secondFrom: string,
    secondTo: string,
  ) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink(name);
    expect(browser.currentHtml).toContain(`<h2>Status</h2><p>${status}</p>`);
    expectIncludesAll(browser.currentHtml, [
      `<td>Status changed</td><td>${secondFrom}</td><td>${secondTo}</td>`,
      `<td>Status changed</td><td>${firstFrom}</td><td>${firstTo}</td>`,
    ]);
  },
);

const attachAccessory = async (
  world: TicketsWorld,
  accessoryName: string,
  parentName: string,
  extra: Record<string, string> = {},
) => {
  const browser = await adminBrowser(world);
  await browser.clickLink("Warehouse");
  await browser.clickLink(parentName);
  const selected = browser.selectForm("Attach accessory", ["accessoryItemId"]);
  const choice = requireValue(
    choicesOffered(selected.form, "accessoryItemId").find(({ label }) =>
      label.endsWith(`— ${accessoryName}`),
    ),
    `The form does not offer ${accessoryName}`,
  );
  await browser.sendSelectedForm(selected, {
    accessoryItemId: choice.value,
    quantityRequired: "1",
    ...extra,
  });
};

When(
  "the owner attaches {string} to {string}",
  function (this: TicketsWorld, accessoryName: string, parentName: string) {
    return attachAccessory(this, accessoryName, parentName);
  },
);

When(
  "the owner attaches {string} as required to {string}",
  function (this: TicketsWorld, accessoryName: string, parentName: string) {
    return attachAccessory(this, accessoryName, parentName, {
      requiredInKit: "true",
    });
  },
);

Then(
  "{string} lists these parent items:",
  async function (
    this: TicketsWorld,
    accessoryName: string,
    expected: DataTable,
  ) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink(accessoryName);
    const table = requireValue(
      [...pageRoot(browser.page).querySelectorAll("h2")].find(
        (heading) => heading.textContent === t("stock.kit.parents_heading"),
      )?.nextElementSibling,
      "The item page does not show its parent table",
    );
    const parents = rowsOnList(table, /^\/admin\/stock\/items\/(\d+)$/);
    expect(parents.map(({ name }) => name)).toEqual(expected.raw().flat());
  },
);

Then(
  "the item cannot retire while kit links remain",
  function (this: TicketsWorld) {
    const browser = scenarioBrowser(this);
    expect(browser.currentHtml).toContain("<h2>Status</h2><p>Available</p>");
    expect(browser.pageText).toContain(
      "This item is still linked to another item in a kit.",
    );
  },
);

Given(
  "the owner adds a listing named {string}",
  async function (this: TicketsWorld, name: string) {
    const browser = await adminBrowser(this);
    await browser.visit("/admin/listing/new");
    await browser.clickLink(t("listings_table.listing_type_picker_custom"));
    await browser.submitForm(
      { maxAttendees: "10", maxQuantity: "1", name, unitPrice: "0" },
      t("listings_table.create_listing"),
    );
  },
);

Given(
  "the owner adds bulk stock named {string} with SKU {string} and quantity {string} to {string}",
  function (
    this: TicketsWorld,
    name: string,
    sku: string,
    quantity: string,
    location: string,
  ) {
    return addStockInWarehouse(this, location, {
      name,
      quantity,
      sku,
      trackingMode: "bulk",
    });
  },
);

When(
  "the owner links {string} to listing {string} with needed quantity {string}",
  async function (
    this: TicketsWorld,
    itemName: string,
    listingName: string,
    quantityRequired: string,
  ) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink(itemName);
    const selected = browser.selectForm("Link listing", ["listingId"]);
    const choice = requireValue(
      choicesOffered(selected.form, "listingId").find(
        ({ label }) => label === listingName,
      ),
      `The form does not offer listing ${listingName}`,
    );
    await browser.sendSelectedForm(selected, {
      listingId: choice.value,
      quantityRequired,
    });
  },
);

Then(
  "the stock list shows {string} linked to {string}",
  async function (this: TicketsWorld, itemName: string, listingsText: string) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    const row = requireValue(
      rowsOnList(browser.page, /\/admin\/stock\/items\/(\d+)/).find(
        (entry) => entry.name === itemName,
      ),
      `The stock list does not show ${itemName}`,
    );
    expect(stockRowCells(row.element)).toContain(listingsText);
  },
);

Then(
  "{string} cannot be deleted while stock is linked to it",
  async function (this: TicketsWorld, listingName: string) {
    const browser = await adminBrowser(this);
    await browser.visit("/admin");
    await browser.clickLink(listingName);
    await browser.clickLink("Actions");
    await browser.clickLink("Delete");
    expect(browser.pageText).toContain(
      "Stock items are still linked to this listing.",
    );
  },
);

Given(
  "the owner creates a warehouse bin named {string} with weight limit {string} grams",
  function (this: TicketsWorld, name: string, maxWeightG: string) {
    return createWarehouseBin(this, name, { maxWeightG });
  },
);

When(
  "the owner adds stock named {string} with SKU {string} weighing {string} grams to {string}",
  function (
    this: TicketsWorld,
    name: string,
    sku: string,
    weightG: string,
    location: string,
  ) {
    return addStockInWarehouse(this, location, { name, sku, weightG });
  },
);

When(
  "the owner filters the stock list by kit state {string}",
  async function (this: TicketsWorld, label: string) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    const choice = requireValue(
      choicesOffered(browser.currentHtml, "kit_state").find(
        (entry) => entry.label === label,
      ),
      `The filter bar does not offer kit state ${label}`,
    );
    await browser.visit(
      `/admin/stock/items?kit_state=${encodeURIComponent(choice.value)}`,
    );
  },
);

Then(
  "the filtered stock list shows {string}",
  function (this: TicketsWorld, itemName: string) {
    const browser = scenarioBrowser(this);
    const names = rowsOnList(
      browser.currentHtml,
      /\/admin\/stock\/items\/(\d+)/,
    ).map((entry) => entry.name);
    expect(names).toContain(itemName);
  },
);

When(
  "the owner turns on reserved items counting as ready in Warehouse settings",
  async function (this: TicketsWorld) {
    const browser = await adminBrowser(this);
    await browser.visit("/admin/settings/warehouse");
    await browser.submitForm({ warehouseReservedReady: "true" }, "Save");
  },
);

Then(
  "the locations list shows {string} with {string} and {string}",
  async function (
    this: TicketsWorld,
    name: string,
    usageText: string,
    alertText: string,
  ) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink("Locations");
    const row = requireValue(
      rowsOnList(browser.currentHtml, /\/admin\/stock\/locations\/(\d+)/).find(
        (entry) => entry.name === name,
      ),
      `The locations list does not show ${name}`,
    );
    expectIncludesAll(row.row, [usageText, alertText]);
  },
);
