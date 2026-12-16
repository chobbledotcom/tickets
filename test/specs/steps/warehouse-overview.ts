import { expect } from "@std/expect";
import * as v from "valibot";
import { lazyRef } from "#fp";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { ScannerMoveResponseSchema } from "#shared/stock/move-receipt.ts";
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
import { scenarioBrowser } from "#test/specs/support/browser.ts";
import { cookiesOf, sendDoorJson } from "#test/specs/support/door.ts";
import { openWarehouse } from "#test/specs/support/warehouse.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { type DataTable, Then, When } from "#test-utils/cucumber.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

type PendingScannerMove = {
  readonly body: Record<string, unknown>;
  readonly path: string;
};

type ScannerMoveWire = v.InferOutput<typeof ScannerMoveResponseSchema>;

const [pendingMove, setPendingMove] = lazyRef<PendingScannerMove | null>(
  () => null,
);
const [replayedMove, setReplayedMove] = lazyRef<ScannerMoveWire | null>(
  () => null,
);

const prepareScannerMove = async (
  world: TicketsWorld,
  sku: string,
  path: string,
  includeAccessories: boolean,
) => {
  const browser = await openWarehouse(world, "Open scanner");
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
  return {
    body: {
      idempotency_key: crypto.randomUUID(),
      include_accessories: includeAccessories,
      location_id: destination.id,
      revision: item.revision,
    },
    browser,
    path: `/api/admin/stock-items/${item.id}/move`,
  };
};

When(
  "the owner puts away {string} in {string} with the warehouse scanner",
  async function (this: TicketsWorld, sku: string, path: string) {
    const move = await prepareScannerMove(this, sku, path, false);
    await sendDoorJson(move.path, move.browser, move.body);
  },
);

When(
  "the owner starts a scanner putaway of {string} with accessories to {string} and loses the reply",
  async function (this: TicketsWorld, sku: string, path: string) {
    const move = await prepareScannerMove(this, sku, path, true);
    await sendDoorJson(move.path, move.browser, move.body);
    setPendingMove({ body: move.body, path: move.path });
  },
);

When(
  "the owner retries the interrupted scanner putaway",
  async function (this: TicketsWorld) {
    const held = requireValue(pendingMove(), "No interrupted scanner putaway");
    const browser = await openWarehouse(this, "Open scanner");
    const body = await sendDoorJson(held.path, browser, held.body);
    setReplayedMove(v.parse(ScannerMoveResponseSchema, body));
  },
);

Then(
  "the replayed scanner receipt shows destination {string}, {string} moved with {string} out for {string}, {string} left in place as {string}, and current location {string}",
  function (
    this: TicketsWorld,
    destinationPath: string,
    movedCount: string,
    outCount: string,
    partialSku: string,
    skippedSku: string,
    skipLabel: string,
    liveLocation: string,
  ) {
    const answer = requireValue(replayedMove(), "No replayed scanner move");
    expect(answer.replayed).toBe(true);
    expect(answer.current_location_path).toBe(liveLocation);
    expect(answer.receipt.kind).toBe("recorded");
    if (answer.receipt.kind !== "recorded") return;
    expect(answer.receipt.destination_path).toBe(destinationPath);
    expect(answer.receipt.partial_moves).toEqual([
      { count: Number(movedCount), out: Number(outCount), sku: partialSku },
    ]);
    expect(
      answer.receipt.skipped_accessories.map(({ reason, sku }) => ({
        label: t(`stock.scanner.skip.${reason}`),
        sku,
      })),
    ).toEqual([{ label: skipLabel, sku: skippedSku }]);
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
