import { hmacHash } from "#crypto/hashing.ts";
import {
  createListing,
  getListingWithCountPrimary,
} from "#db/listings/records.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { itemListingLinks } from "#db/stock/item-listings.ts";
import { t } from "#i18n";
import { performListingDelete } from "#shared/listings-actions.ts";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult } from "#shared/result.ts";
import { testListingInput } from "#test-utils/factories.ts";
import {
  findLinkPair,
  type ItemEndpointAction,
  linkSnapshot,
  observeLinkTrail,
  prepareStockItems,
  type StockItems,
  sendItemEndpoint,
} from "./links-fixture.ts";

type Id = 1 | 2;

/** Item, listing, and requested quantity. Zero marks an unused argument. */
type LinkCommand =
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

type Fixture = StockItems & {
  listings: readonly [0, number, number];
};

const prepare = async () => {
  const base = await prepareStockItems(["bulk", "unit"]);
  const x = await newListing("x");
  const y = await newListing("y");
  return { ...base, listings: [0, x.id, y.id] as const };
};

/** Read all four possible pairs from the link table itself. A join to a live
 * endpoint would hide an orphan. Only an absent pair has a quantity of zero. */
const read = linkSnapshot(
  from(tables.listings).pick("id"),
  from(tables.stock_item_listings).everyColumn(),
);

const stored = async (fixture: Fixture) => {
  const {
    rows: [listings, links],
    snapshot,
  } = await read(fixture);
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
  return snapshot({
    AX: quantity(1, 1),
    AY: quantity(1, 2),
    BX: quantity(2, 1),
    BY: quantity(2, 2),
    count: links.length,
    X: listing(1),
    Y: listing(2),
  });
};

/** A refusal from another rule is not evidence that a stock link blocked deletion. */
export const linkDeleteResult = (refusal: string | null) => {
  if (refusal === null) return okResult(null);
  if (refusal === t("error.listing_has_stock")) return errorResult("has_stock");
  throw new Error(`Unexpected listing delete refusal: ${refusal}`);
};

const removeListing = async (id: number) => {
  const listing = requireValue(
    await getListingWithCountPrimary(id),
    `Missing listing ${id} before its delete`,
  );
  return linkDeleteResult(await performListingDelete(listing));
};

const send = async (
  fixture: Fixture,
  [action, item, listing, quantity]: LinkCommand,
  revision: (id: Id) => number,
) => {
  const id = fixture.itemId(item);
  const target = fixture.listings[listing];
  switch (action) {
    case "attach":
      return itemListingLinks.attach(id, target, quantity);
    case "update":
      return itemListingLinks.update(id, target, quantity);
    case "detach":
      return itemListingLinks.ops.detach(id, target);
    case "deleteListing":
      return removeListing(target);
    default:
      return sendItemEndpoint(
        action,
        id,
        fixture.sku(item),
        fixture.home,
        revision(item),
      );
  }
};

export const observeLinks = observeLinkTrail({
  prepare,
  send,
  stored,
});
