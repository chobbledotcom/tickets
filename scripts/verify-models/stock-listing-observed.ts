import { hmacHash } from "#crypto/hashing.ts";
import { executeReturningRow } from "#db/client.ts";
import {
  createListing,
  getListingWithCountPrimary,
} from "#db/listings/records.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  attachStockItemListing,
  listingLinkOps,
  updateStockItemListing,
} from "#db/stock/item-listings.ts";
import {
  deleteStockItem,
  type StockItem,
  stockItemWrites,
  transitionStockItem,
} from "#db/stock/items.ts";
import { update } from "#db/write.ts";
import { lazyRef, mapSequential } from "#fp";
import { t } from "#i18n";
import {
  addItem,
  addLocation,
  commandSides,
  itemForm,
  withStockDb,
} from "#scripts/verify-models/stock-fixtures.ts";
import { performListingDelete } from "#shared/listings-actions.ts";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, requireSuccess } from "#shared/result.ts";
import { testListingInput } from "#test-utils/factories.ts";

type Id = 1 | 2;

/** Item, listing, and requested quantity. Zero marks an unused argument. */
export type LinkCommand =
  | readonly ["attach" | "update", Id, Id, 1 | 2]
  | readonly ["detach", Id, Id, 0]
  | readonly ["deleteItem" | "retire" | "setBulk" | "setUnit", Id, 0, 0]
  | readonly ["deleteListing", 0, Id, 0];

const newListing = async (slug: string) =>
  createListing({
    ...testListingInput({ name: slug }),
    slug,
    slugIndex: await hmacHash(slug),
  });

type Fixture = {
  readonly home: number;
  readonly items: readonly [0, number, number];
  readonly listings: readonly [0, number, number];
};

const prepare = async (): Promise<Fixture> => {
  const home = await addLocation("SITE", "");
  const a = requireSuccess(
    await stockItemWrites.create({
      ...itemForm("A", home.id, null),
      trackingMode: "bulk",
    }),
  );
  const b = await addItem("B", home.id);
  const x = await newListing("x");
  const y = await newListing("y");
  return {
    home: home.id,
    items: [0, a.id, b.id],
    listings: [0, x.id, y.id],
  };
};

const itemState = (row?: Pick<StockItem, "status" | "trackingMode">) => {
  if (!row) return "absent";
  if (row.status === "retired") return "retired";
  if (row.status !== "available") {
    throw new Error(`Unexpected item status in the link model: ${row.status}`);
  }
  return row.trackingMode;
};

/** Read all four possible pairs from the link table itself. A join to a live
 * endpoint would hide an orphan. Only an absent pair has a quantity of zero. */
const stored = async (fixture: Fixture) => {
  const [items, listings, links] = await readBatchPrimary([
    from(tables.stock_items).pick("id", "status", "trackingMode", "revision"),
    from(tables.listings).pick("id"),
    from(tables.stock_item_listings).pick(
      "stockItemId",
      "listingId",
      "quantityRequired",
    ),
  ]);
  const item = (id: Id) => items.find((row) => row.id === fixture.items[id]);
  const listing = (id: Id) =>
    listings.some((row) => row.id === fixture.listings[id]);
  const quantity = (itemId: Id, listingId: Id) =>
    links.find(
      (row) =>
        row.stockItemId === fixture.items[itemId] &&
        row.listingId === fixture.listings[listingId],
    )?.quantityRequired ?? 0;
  return {
    revision: (id: Id) => item(id)?.revision ?? 0,
    state: {
      A: itemState(item(1)),
      AX: quantity(1, 1),
      AY: quantity(1, 2),
      B: itemState(item(2)),
      BX: quantity(2, 1),
      BY: quantity(2, 2),
      X: listing(1),
      Y: listing(2),
    },
  };
};

/** Only the stock refusal has the model outcome `has_stock`. A different
 * guard cannot supply evidence for that outcome. */
const removeListing = async (id: number) => {
  const listing = requireValue(
    await getListingWithCountPrimary(id),
    `Missing listing ${id} before its delete`,
  );
  const refusal = await performListingDelete(listing);
  if (refusal === null) return okResult(null);
  if (refusal === t("error.listing_has_stock")) return errorResult("has_stock");
  throw new Error(`Unexpected listing delete refusal: ${refusal}`);
};

export type LinkFault = "wrongPair" | "detachBoth" | "retiredLinked";

const send = async (
  fixture: Fixture,
  [action, item, listing, quantity]: LinkCommand,
  revision: (id: Id) => number,
  fault?: LinkFault,
) => {
  const id = fixture.items[item];
  const target = fixture.listings[listing];
  switch (action) {
    case "attach":
      return attachStockItemListing(id, target, quantity);
    case "update":
      return updateStockItemListing(
        id,
        fault === "wrongPair" ? fixture.listings[1] : target,
        quantity,
      );
    case "detach":
      if (fault === "detachBoth") {
        requireSuccess(await listingLinkOps.detach(fixture.items[2], target));
      }
      return listingLinkOps.detach(id, target);
    case "retire":
      if (fault === "retiredLinked") {
        // This control bypasses the guard on the isolated database only.
        return okResult(
          await executeReturningRow(
            update(tables.stock_items, { status: "retired" })
              .where({ id })
              .returning("id"),
          ),
        );
      }
      return transitionStockItem(id, {
        event: "retire",
        revision: revision(item),
      });
    case "setUnit":
    case "setBulk":
      return stockItemWrites.update(id, {
        ...itemForm(item === 1 ? "A" : "B", fixture.home, revision(item)),
        trackingMode: action === "setUnit" ? "unit" : "bulk",
      });
    case "deleteListing":
      return removeListing(target);
    case "deleteItem":
      return deleteStockItem(id);
  }
};

/** No other writer shares this database. The state after a command is also
 * the state before the next command. A fault applies only to the last step. */
export const observeLinks = (
  commands: readonly LinkCommand[],
  fault?: LinkFault,
) =>
  withStockDb(async () => {
    const fixture = await prepare();
    const [readState, setState] = lazyRef(() => stored(fixture));
    const observe = async (command: LinkCommand) => {
      const before = await readState();
      const result = await send(
        fixture,
        command,
        before.revision,
        command === commands.at(-1) ? fault : undefined,
      );
      const next = stored(fixture);
      setState(next);
      const [action, item, listing, quantity] = command;
      return {
        action,
        item,
        listing,
        outcome: result.ok ? "written" : result.error,
        quantity,
        ...commandSides(before.state, (await next).state),
      };
    };
    return mapSequential(observe)(commands);
  });
