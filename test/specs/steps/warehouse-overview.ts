import { expect } from "@std/expect";
import * as v from "valibot";
import { requireValue } from "#shared/required-value.ts";
import {
  ScannerInspectItemSchema,
  WarehouseScanResultSchema,
} from "#shared/stock/wire.ts";
import { createApp } from "#test/blackbox/driver.ts";
import {
  recordFacts,
  recordPanel,
  recordRows,
  tableRows,
} from "#test/blackbox/record-pages.ts";
import {
  needRows,
  offerRows,
  packingRows,
  RESULTS,
} from "#test/blackbox/stock/reservations.ts";
import { adminBrowser, scenarioBrowser } from "#test/specs/support/browser.ts";
import { cookiesOf, sendDoorJson } from "#test/specs/support/door.ts";
import {
  choicesOffered,
  rowsOnList,
} from "#test/specs/support/form-controls/reading.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { type DataTable, Given, Then, When } from "#test-utils/cucumber.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";
import {
  ALL_CHECKBOXES,
  selectedEntries,
  selectForm,
} from "#test-utils/test-browser/pressing.ts";

const openPools = async (world: TicketsWorld) => {
  const browser = await adminBrowser(world);
  await browser.clickLink("Warehouse");
  await browser.clickLink("Pools");
  return browser;
};

Given(
  "the owner creates a stock pool named {string}",
  async function (this: TicketsWorld, name: string) {
    const browser = await openPools(this);
    await browser.clickLink("Add pool");
    expect(browser.pageText).toContain("Pool name");
    await browser.submitForm({ name }, "Create pool");
  },
);

When(
  "the owner chooses {string} as the item's pool",
  async function (this: TicketsWorld, name: string) {
    const browser = scenarioBrowser(this);
    await browser.clickLink("Edit");
    const edit = browser.selectForm("Save Changes", ["poolId"]);
    const pool = requireValue(
      choicesOffered(edit.form, "poolId").find(({ label }) => label === name),
      `The Pool list does not offer ${name}`,
    );
    await browser.sendSelectedForm(edit, { poolId: pool.value });
  },
);

Then(
  "the stock pool {string} lists only {string}",
  async function (this: TicketsWorld, pool: string, item: string) {
    const browser = await openPools(this);
    await browser.clickLink(pool);
    const panel = recordPanel(browser.page, "Items in this pool");
    const members = rowsOnList(panel, /^\/admin\/stock\/items\/(\d+)$/);
    expect(members.map(({ name }) => name)).toEqual([item]);
  },
);

When(
  "the owner puts away {string} in {string} with the warehouse scanner",
  async function (this: TicketsWorld, sku: string, path: string) {
    const browser = await adminBrowser(this);
    await browser.clickLink("Warehouse");
    await browser.clickLink("Open scanner");
    const app = createApp(browser.handleRequest, cookiesOf(browser));
    const read = async <Schema extends v.GenericSchema>(
      url: string,
      schema: Schema,
    ) => {
      const answer = await app.get(url);
      expect(answer.status).toBe(200);
      return v.parse(schema, JSON.parse(answer.html));
    };
    const scan = (code: string) =>
      read(
        `/api/admin/warehouse/scan?q=${encodeURIComponent(code)}`,
        WarehouseScanResultSchema,
      );
    const destination = await scan(path);
    expect(destination.kind).toBe("stock_location");
    const stock = await scan(sku);
    expect(stock.kind).toBe("stock_item");
    const { item } = await read(
      `/api/admin/warehouse/inspect?kind=stock_item&id=${stock.id}`,
      ScannerInspectItemSchema,
    );
    await sendDoorJson(`/api/admin/stock-items/${item.id}/move`, browser, {
      idempotency_key: crypto.randomUUID(),
      location_id: destination.id,
      revision: item.revision,
    });
  },
);

Then(
  "Overview shows {string} with SKU {string} in {string} as {string}",
  function (
    this: TicketsWorld,
    name: string,
    sku: string,
    location: string,
    status: string,
  ) {
    const page = scenarioBrowser(this).page;
    const root = pageRoot(page);
    expect(
      root.querySelector('.entity-tabs [aria-current="page"]')?.textContent,
    ).toBe("Overview");
    expect(root.querySelector(".record-sheet-sidebar h2")?.textContent).toBe(
      name,
    );
    expect(recordFacts(page)).toMatchObject({
      Location: location,
      SKU: sku,
      Status: status,
    });
  },
);

Then(
  "History shows these changes, newest first:",
  function (this: TicketsWorld, expected: DataTable) {
    const history = recordPanel(scenarioBrowser(this).page, "History");
    const rows = recordRows(history).map(({ cells }) =>
      cells.slice(1).map((cell) => cell.textContent),
    );
    const changes = v.array(
      v.strictTuple([v.string(), v.string(), v.string()]),
    );
    expect(rows).toEqual(v.parse(changes, expected.raw()));
  },
);

When(
  "the owner opens Stock on the customer record",
  async function (this: TicketsWorld) {
    await scenarioBrowser(this).clickLink("Stock");
  },
);

When(
  "the owner opens {string} from the customer's Overview",
  async function (this: TicketsWorld, item: string) {
    const browser = scenarioBrowser(this);
    await browser.clickLink("Overview");
    const panel = recordPanel(browser.page, "Stock reservations");
    expect(pageText(panel)).toContain(item);
    await browser.clickLink(item);
  },
);

Then(
  "the owner can return to the {string} booking for {string} from Stock reservations",
  async function (this: TicketsWorld, listing: string, name: string) {
    const browser = scenarioBrowser(this);
    const panel = recordPanel(browser.page, "Stock reservations");
    expect(pageText(panel)).toContain(name);
    const booking = pageText(pageRegion(panel, "a", listing));
    expect(booking).toContain(`${listing} · Booking #`);
    await browser.clickLink(booking);
  },
);

const bookingSection = (world: TicketsWorld, listing: string) => {
  const page = scenarioBrowser(world).page;
  const booking = pageRegion(page, "section[data-booking-id]", listing);
  expect(pageText(booking)).toContain(`${listing} · Booking #`);
  return booking;
};

const bookingRows = (world: TicketsWorld, listing: string) =>
  packingRows(bookingSection(world, listing));

const onStock = (world: TicketsWorld) =>
  pageRegion(scenarioBrowser(world).page, RESULTS, "Stock availability");

Then(
  "{int} of {string} are still needed and only {int} are free",
  function (this: TicketsWorld, gap: number, item: string, free: number) {
    const panel = onStock(this);
    expect(packingRows(panel)).toMatchObject([
      { free: String(free), gap: String(gap), name: item },
    ]);
    const choice = selectForm(panel, "Reserve");
    expect(Object.fromEntries(selectedEntries(choice)).quantity).toBe(
      String(free),
    );
  },
);

When("the owner selects Browse all stock", async function (this: TicketsWorld) {
  await scenarioBrowser(this).clickLink("Browse all stock");
});

When(
  "the owner reviews the hold for {string} on SKU {string}",
  async function (this: TicketsWorld, recipient: string, sku: string) {
    const browser = scenarioBrowser(this);
    await browser.submitForm({ sku }, "Search");
    await browser.submitForm({}, "Review transfer");
    expect(browser.pageText).toContain(recipient);
    expect(browser.pageText).toContain(sku);
  },
);

When(
  "the owner selects {string} for the speaker/cables",
  async function (this: TicketsWorld, action: string) {
    await scenarioBrowser(this).submitForm({}, action);
  },
);

Then(
  "the {string} booking has {string} with SKU {string} reserved",
  function (this: TicketsWorld, listing: string, item: string, sku: string) {
    expect(bookingRows(this, listing)).toMatchObject([
      {
        actions: "Check out Cancel reservation",
        extra: "",
        gap: "",
        name: item,
        needed: "1",
        out: "0",
        reserved: "1",
        sku,
      },
    ]);
  },
);

When(
  "the owner returns the speaker to bin {string}",
  async function (this: TicketsWorld, path: string) {
    const browser = scenarioBrowser(this);
    const selected = browser.selectForm("Return", ["destination"]);
    const bin = requireValue(
      choicesOffered(selected.form, "destination").find(
        ({ label }) => label === path,
      ),
      `Missing bin ${path}`,
    );
    await browser.sendSelectedForm(selected, { destination: bin.value });
  },
);

const availableUnit = (name: string, sku: string, location: string) => ({
  actions: "Reserve Check out now",
  free: "1",
  gap: "1",
  location,
  name,
  needed: "1",
  out: "0",
  reserved: "0",
  sku,
  status: "",
});

Then(
  "the speaker is back in bin {string}",
  function (this: TicketsWorld, path: string) {
    const browser = scenarioBrowser(this);
    expect(browser.pageText).toContain(`Speaker returned to ${path}.`);
    expect(packingRows(onStock(this))).toMatchObject([
      availableUnit("Speaker", "SPK", path),
    ]);
  },
);

When(
  "the owner selects {string} for {int} cables",
  async function (this: TicketsWorld, action: string, count: number) {
    await scenarioBrowser(this).submitForm({ quantity: String(count) }, action);
  },
);

Then(
  "the {string} packing list shows {int} of {string} with SKU {string} checked out and {int} still needed",
  function (
    this: TicketsWorld,
    listing: string,
    quantity: number,
    item: string,
    sku: string,
    gap: number,
  ) {
    expect(bookingRows(this, listing)).toMatchObject([
      {
        actions: expect.stringContaining(`Return ${quantity} to B1`),
        extra: "",
        gap: String(gap),
        location: "B1",
        name: item,
        needed: String(quantity + gap),
        out: String(quantity),
        reserved: "0",
        sku,
      },
    ]);
  },
);

Then(
  "the {string} {word} offers {string} with SKU {string} again",
  function (
    this: TicketsWorld,
    listing: string,
    view: string,
    item: string,
    sku: string,
  ) {
    const section = bookingSection(this, listing);
    const panel = onStock(this);
    const unit = availableUnit(item, sku, "B1");
    if (view === "search") {
      expect(needRows(section)).toEqual([[item, sku, "1", "0", "1"]]);
      const confirmation = `${unit.actions} Reservation cancelled. ${item} × 1.`;
      expect(offerRows(panel)).toEqual([
        [item, sku, unit.location, "Available", "1", "0", "1", confirmation],
      ]);
    } else {
      expect(packingRows(section)).toMatchObject([unit]);
    }
    expect(pageText(panel)).toContain("Reservation cancelled.");
  },
);

const reserveKit = async (
  world: TicketsWorld,
  item: string,
  fields: Record<string, string>,
) => {
  const browser = scenarioBrowser(world);
  const choice = browser.selectForm("Reserve", ["quantity", "includeKit"]);
  expect(choice.form.closest("tr")?.querySelector("a")?.textContent).toBe(item);
  expect(pageText(choice.form)).toContain("Include required parts");
  expect(choice.form.querySelector("summary")?.textContent).toBe(
    "Required parts",
  );
  await browser.sendSelectedForm(choice, {
    includeKit: ALL_CHECKBOXES,
    ...fields,
  });
};

When(
  "the owner reserves {int} of {string} with their required parts",
  async function (this: TicketsWorld, count: number, item: string) {
    await reserveKit(this, item, { quantity: String(count) });
  },
);

When(
  "the owner reserves the suggested quantity of {string} with their required parts",
  async function (this: TicketsWorld, item: string) {
    await reserveKit(this, item, {});
  },
);

Then("Stock says {string}", function (this: TicketsWorld, message: string) {
  const panel = onStock(this);
  expect(pageText(panel)).toContain(message);
  const buttons = Array.from(panel.querySelectorAll("button"), pageText);
  expect(buttons).not.toContain("Reserve");
  expect(buttons).not.toContain("Check out now");
});

Then(
  "the {string} booking has {int} of {string} with SKU {string} in {int} reservation(s) and still needs {int}",
  function (
    this: TicketsWorld,
    listing: string,
    reserved: number,
    item: string,
    sku: string,
    claims: number,
    gap: number,
  ) {
    const rows = bookingRows(this, listing).filter((row) => row.sku === sku);
    expect(rows).toMatchObject([
      {
        extra: "",
        gap: gap === 0 ? "" : String(gap),
        name: item,
        needed: String(reserved + gap),
        out: "0",
        reserved: String(reserved),
      },
    ]);
    const { actions } = requireValue(rows[0], `Missing ${sku}`);
    expect(actions.match(/Check out(?! now)/g)).toHaveLength(claims);
    expect(actions.match(/Cancel reservation/g)).toHaveLength(claims);
  },
);

Then(
  "the {string} booking shows {int} held and {int} free today for {string}",
  function (
    this: TicketsWorld,
    listing: string,
    held: number,
    free: number,
    item: string,
  ) {
    const results = pageRegion(
      bookingSection(this, listing),
      RESULTS,
      "Available today",
    );
    expect(pageText(results)).toContain("Available today");
    const counts = offerRows(results).map(([name, , , , , onHold, left]) => [
      name,
      onHold,
      left,
    ]);
    expect(counts).toEqual([[item, String(held), String(free)]]);
  },
);

Then(
  "the owner sees that the {string} booking will need {int} of {string} instead of {int}",
  function (
    this: TicketsWorld,
    listing: string,
    after: number,
    item: string,
    before: number,
  ) {
    expect(tableRows(bookingSection(this, listing))).toEqual([
      ["Stock item", item, String(before), String(after), "0", "0"],
    ]);
  },
);

When(
  "the owner confirms the stock change",
  async function (this: TicketsWorld) {
    await scenarioBrowser(this).submitForm({}, "Confirm change");
  },
);

Then(
  "the {string} booking needs {int} from the {string} pool",
  function (this: TicketsWorld, listing: string, count: number, pool: string) {
    const section = bookingSection(this, listing);
    expect(needRows(section)).toEqual([
      [pool, String(count), "0", String(count)],
    ]);
    expect(packingRows(section)).toEqual([]);
  },
);

Then(
  "the {string} packing list needs {int} of {string} with SKU {string} and shows {int} free",
  function (
    this: TicketsWorld,
    listing: string,
    quantity: number,
    item: string,
    sku: string,
    free: number,
  ) {
    expect(bookingRows(this, listing)).toMatchObject([
      {
        free: String(free),
        gap: String(quantity),
        name: item,
        needed: String(quantity),
        out: "0",
        reserved: "0",
        sku,
      },
    ]);
  },
);
