import { expect } from "@std/expect";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { recordFacts, recordPanel } from "#test/blackbox/record-pages.ts";
import { adminBrowser, scenarioBrowser } from "#test/specs/support/browser.ts";
import {
  choicesOffered,
  rowsOnList,
} from "#test/specs/support/form-controls/reading.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { type DataTable, Given, Then, When } from "#test-utils/cucumber.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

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
    expect(recordFacts(browser.page).Status).toBe("In use");
    expect(browser.pageText).toContain(
      "This location still has locations or stock inside it.",
    );
  },
);

const openStockItem = async (world: TicketsWorld, name: string) => {
  const browser = await adminBrowser(world);
  await browser.clickLink("Warehouse");
  await browser.clickLink(name);
  return browser;
};

const placeWarehouseHold = async (
  world: TicketsWorld,
  name: string,
  fields: Record<string, string>,
) => {
  const browser = await openStockItem(world, name);
  await browser.submitForm(fields, "Review hold");
  await browser.submitForm({}, "Place hold");
};

When(
  "the owner places a hold on {string} for {string}",
  function (this: TicketsWorld, name: string, heldFor: string) {
    return placeWarehouseHold(this, name, { heldFor });
  },
);

When(
  "the owner holds {int} of {string} for {string}",
  function (this: TicketsWorld, count: number, name: string, heldFor: string) {
    return placeWarehouseHold(this, name, { heldFor, quantity: String(count) });
  },
);

Then(
  "the batch has {int} on hand, {int} held and {int} free",
  function (this: TicketsWorld, total: number, held: number, free: number) {
    const { page } = scenarioBrowser(this);
    expect(recordFacts(page)).toMatchObject({
      "On hand": String(total),
      Status: "Reserved",
    });
    expect(pageText(recordPanel(page, "Holds"))).toContain(
      `Held ${held} Free ${free}`,
    );
  },
);

When(
  "the owner releases the hold on {string} for {string}",
  async function (this: TicketsWorld, name: string, heldFor: string) {
    const browser = await openStockItem(this, name);
    expect(recordPanel(browser.page, "Holds").textContent).toContain(heldFor);
    await browser.submitForm({}, "Release hold");
  },
);

When(
  "the owner changes the status of {string} with {string}",
  async function (this: TicketsWorld, name: string, button: string) {
    const browser = await openStockItem(this, name);
    await browser.submitForm({}, button);
  },
);

const attachAccessory = async (
  world: TicketsWorld,
  accessoryName: string,
  parentName: string,
  extra: Record<string, string> = {},
) => {
  const browser = await openStockItem(world, parentName);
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
    const browser = await openStockItem(this, accessoryName);
    const table = recordPanel(browser.page, t("stock.kit.parents_heading"));
    const parents = rowsOnList(table, /^\/admin\/stock\/items\/(\d+)$/);
    expect(parents.map(({ name }) => name)).toEqual(expected.raw().flat());
  },
);

Then(
  "the item cannot retire while kit links remain",
  function (this: TicketsWorld) {
    const browser = scenarioBrowser(this);
    expect(recordFacts(browser.page).Status).toBe("Available");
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

const linkListing = async (
  browser: ReturnType<typeof scenarioBrowser>,
  listingName: string,
  quantityRequired: string,
) => {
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
};

When(
  "the owner links {string} to listing {string} with needed quantity {string}",
  async function (
    this: TicketsWorld,
    item: string,
    listing: string,
    count: string,
  ) {
    await linkListing(await openStockItem(this, item), listing, count);
  },
);

When(
  "the owner links this pool to listing {string} with needed quantity {string}",
  async function (this: TicketsWorld, listing: string, count: string) {
    await linkListing(scenarioBrowser(this), listing, count);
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
      "This listing still needs stock. Detach all stock items and pools first.",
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
