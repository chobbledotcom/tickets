import { hmacHash } from "#crypto/hashing.ts";
import {
  createListing,
  getListingWithCountPrimary,
} from "#db/listings/records.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  attachStockItemListing,
  listingLinkOps,
  updateStockItemListing,
} from "#db/stock/item-listings.ts";
import {
  findLinkPair,
  type ItemEndpointAction,
  observeLinkTrail,
  prepareStockItems,
  readItemsAnd,
  sendItemEndpoint,
} from "#scripts/verify-models/stock-link-model.ts";
import { linkDeleteResult } from "#scripts/verify-models/stock-listing-facts.ts";
import { performListingDelete } from "#shared/listings-actions.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireSuccess } from "#shared/result.ts";
import { testListingInput } from "#test-utils/factories.ts";

type Id = 1 | 2;

/** Item, listing, and requested quantity. Zero marks an unused argument. */
export type LinkCommand =
  | readonly ["attach" | "update", Id, Id, 1 | 2]
  | readonly ["detach", Id, Id, 0]
  | readonly [ItemEndpointAction, Id, 0, 0]
  | readonly ["deleteListing", 0, Id, 0];

const newListing = async (slug: string) =>
  createListing({
    ...testListingInput({ name: slug }),
    slug,
    slugIndex: await hmacHash(slug),
  });

type Fixture = Awaited<ReturnType<typeof prepare>>;

const prepare = async () => {
  const base = await prepareStockItems(["bulk", "unit"]);
  const x = await newListing("x");
  const y = await newListing("y");
  return { ...base, listings: [0, x.id, y.id] as const };
};

/** Read all four possible pairs from the link table itself. A join to a live
 * endpoint would hide an orphan. Only an absent pair has a quantity of zero. */
const stored = async (fixture: Fixture) => {
  const {
    revision,
    rows: [listings, links],
    stateOf,
  } = await readItemsAnd(fixture.items, [
    from(tables.listings).pick("id"),
    from(tables.stock_item_listings).everyColumn(),
  ]);
  const listing = (id: Id) =>
    listings.some((row) => row.id === fixture.listings[id]);
  const quantity = (itemId: Id, listingId: Id) =>
    findLinkPair(
      links,
      "stockItemId",
      "listingId",
      fixture.itemId(itemId),
      fixture.listings[listingId],
    )?.quantityRequired ?? 0;
  return {
    revision,
    state: {
      A: stateOf(1),
      AX: quantity(1, 1),
      AY: quantity(1, 2),
      B: stateOf(2),
      BX: quantity(2, 1),
      BY: quantity(2, 2),
      X: listing(1),
      Y: listing(2),
    },
  };
};

const removeListing = async (id: number) => {
  const listing = requireValue(
    await getListingWithCountPrimary(id),
    `Missing listing ${id} before its delete`,
  );
  return linkDeleteResult(await performListingDelete(listing));
};

export type LinkFault = "wrongPair" | "detachBoth" | "retiredLinked";

const send = async (
  fixture: Fixture,
  [action, item, listing, quantity]: LinkCommand,
  revision: (id: Id) => number,
  fault?: LinkFault,
) => {
  const id = fixture.itemId(item);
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
        requireSuccess(await listingLinkOps.detach(fixture.itemId(2), target));
      }
      return listingLinkOps.detach(id, target);
    case "deleteListing":
      return removeListing(target);
    default:
      return sendItemEndpoint(
        action,
        id,
        item === 1 ? "A" : "B",
        fixture.home,
        revision(item),
        fault === "retiredLinked",
      );
  }
};

export const observeLinks = observeLinkTrail({
  fieldsOf: ([action, item, listing, quantity]: LinkCommand) => ({
    action,
    item,
    listing,
    quantity,
  }),
  prepare,
  send,
  stored,
});
