import { type DataTable, Given, Then, When } from "@cucumber/cucumber";
import { expect } from "@std/expect";
import { requireValue } from "#shared/required-value.ts";
import { adminBrowser, scenarioBrowser } from "#test/specs/support/browser.ts";
import {
  choicesOffered,
  rowsOnList,
} from "#test/specs/support/form-controls/reading.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

Given(
  "the owner creates a warehouse bin named {string}",
  async function (this: TicketsWorld, name: string) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink("Locations");
    await browser.clickLink("Add location");
    await browser.submitForm(
      { code: name, kind: "bin", name },
      "Create location",
    );
  },
);

When(
  "the owner adds stock named {string} with SKU {string} to {string}",
  async function (
    this: TicketsWorld,
    name: string,
    sku: string,
    location: string,
  ) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink("Add stock");
    const choice = requireValue(
      choicesOffered(browser.currentHtml, "locationId").find(
        ({ label }) => label === location,
      ),
      `The form does not offer ${location}`,
    );
    await browser.submitForm(
      { locationId: choice.value, name, sku },
      "Create stock item",
    );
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
      rowsOnList(browser.currentHtml, /\/admin\/stock\/items\/(\d+)/).find(
        (entry) => entry.name === name,
      ),
      `The stock list does not show ${name}`,
    );
    expectIncludesAll(row.row, [
      `<td>${sku}</td>`,
      `<td>${location}</td>`,
      "<td>—</td>",
    ]);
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

When(
  "the owner attaches {string} to {string}",
  async function (
    this: TicketsWorld,
    accessoryName: string,
    parentName: string,
  ) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink(parentName);
    const choice = requireValue(
      choicesOffered(browser.currentHtml, "accessoryItemId").find(({ label }) =>
        label.endsWith(`— ${accessoryName}`),
      ),
      `The form does not offer ${accessoryName}`,
    );
    await browser.submitForm(
      { accessoryItemId: choice.value, quantityRequired: "1" },
      "Attach accessory",
    );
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
      /<h2>Used as an accessory for<\/h2>([\s\S]*?)<\/table>/.exec(
        browser.currentHtml,
      )?.[1],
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
