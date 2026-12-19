import { expect } from "@std/expect";
import * as v from "valibot";
import {
  ScannerInspectItemSchema,
  WarehouseScanResultSchema,
} from "#shared/stock/wire.ts";
import { createApp } from "#test/blackbox/driver.ts";
import {
  recordFacts,
  recordPanel,
  recordRows,
} from "#test/blackbox/record-pages.ts";
import { adminBrowser, scenarioBrowser } from "#test/specs/support/browser.ts";
import { cookiesOf, sendDoorJson } from "#test/specs/support/door.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { type DataTable, Then, When } from "#test-utils/cucumber.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import {
  cellText,
  pageRegion,
  pageText,
} from "#test-utils/test-browser/parsing.ts";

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

Then(
  "the {string} booking needs {int} of {string} with SKU {string}",
  function (
    this: TicketsWorld,
    listing: string,
    quantity: number,
    item: string,
    sku: string,
  ) {
    const page = scenarioBrowser(this).page;
    const booking = pageRegion(page, "section[data-booking-id]", listing);
    expect(pageText(booking)).toContain(`${listing} · Booking #`);
    const rows = recordRows(booking).map(({ cells }) => cells.map(cellText));
    expect(rows).toEqual([[item, sku, String(quantity)]]);
  },
);
