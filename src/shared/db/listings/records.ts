/** Cache-aware listing records, CRUD, and basic reads. */

import { hmacHash } from "#crypto/hashing.ts";
import type { BlindIndex } from "#crypto/sealed.ts";
import { executeBatch, queryOnePrimary, type TxScope } from "#db/client.ts";
import { normalizeUtcDatetime } from "#db/codecs/fields.ts";
import { json } from "#db/codecs/kinds.ts";
import {
  knownPart,
  type PagePart,
  projectPageRows,
  readPage,
} from "#db/fill-together.ts";
import { imageColumns, listingImagePart, openItemImages } from "#db/images.ts";
import { createKeyedCache } from "#db/keyed-cache.ts";
import { syncListingPrices } from "#db/listing-price-sync.ts";
import {
  dayCountPriceStatements,
  listingDayPricesPart,
} from "#db/listing-prices.ts";
import { LISTING_AGGREGATE_WRITE_COLUMNS } from "#db/migrations/schema/listing-aggregates.ts";
import {
  existsOn,
  type NewRecord,
  namesByIds,
  newRecordOf,
  records,
  rowValuesOf,
} from "#db/record-table.ts";
import {
  inQuery,
  type ValuesStatement,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { slugTakenIn } from "#db/slug-registry.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { reservedUnits } from "#db/stock/reservations.ts";
import { byHashedKey, tableCache } from "#db/table-cache.ts";
import { TransactionValidationError } from "#db/transaction-error.ts";
import { byId, mapParallel } from "#fp";
import { t } from "#i18n";
import {
  resolveListingDate,
  resolveListingDefaults,
} from "#shared/listings/defaults.ts";
import {
  LISTING_FIELDS,
  type ListingInput,
} from "#shared/records/listing-fields.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { fixedDay } from "#shared/stock/booking-availability.ts";
import {
  type DayPrices,
  DayPricesSchema,
  type ItemImageColumns,
  type Listing,
  type ListingWithCount,
} from "#types";
import {
  type GetListingsQuery,
  getListingRows,
  type ListingRecordRow,
  type ListingWhere,
  listingReader,
} from "./select.ts";

/** The day prices that a listing read projects as JSON. */
const dayPricesJson = json(DayPricesSchema, "listings.day_prices");

/** Open the projected values of a listing read and work out its profit. */
const decryptStoredListingWithCount = async ({
  cost,
  dayPrices,
  imageAltText,
  imageThumbUrl,
  imageUrl,
  income,
  ...stored
}: ListingRecordRow): Promise<ListingWithCount> => {
  const incomeAmount = Number(income);
  const costAmount = Number(cost);
  return {
    ...stored,
    ...(await openItemImages(
      { imageAltText, imageThumbUrl, imageUrl },
      `listing ${stored.id}`,
    )),
    cost: costAmount,
    dayPrices: await dayPricesJson.decode(dayPrices, stored.id),
    income: incomeAmount,
    profit: incomeAmount - costAmount,
    ticketsCount: Number(stored.ticketsCount),
  };
};

/** Convert a projected DB row and overlay the effective listing values: the
 * type-derived date gate, then the inherited defaults. */
export const decryptListingWithCount = async (
  row: ListingRecordRow,
): Promise<ListingWithCount> =>
  resolveListingDefaults(
    resolveListingDate(await decryptStoredListingWithCount(row)),
    settingsRead.listingDefaults,
    settingsRead.features.logistics,
  );

/** The listing rows that `query` reads, each opened by `decrypt`. */
const openedListingRows =
  (decrypt: (row: ListingRecordRow) => Promise<ListingWithCount>) =>
  async (query: GetListingsQuery): Promise<ListingWithCount[]> =>
    mapParallel(decrypt)(await getListingRows(query));

/** Read requested listings' stored values without overlaying inherited defaults. */
export const getStoredListingsWithCountsByIds = (
  ids: readonly number[],
): Promise<ListingWithCount[]> =>
  openedListingRows(decryptStoredListingWithCount)({
    where: { ids: [...ids] },
  });

const listingById = (id: number) =>
  typedSql<RowsStatement<ListingRecordRow>>(
    listingReader.statement({ where: { ids: [id] } }),
  );

const listingPart =
  (decrypt: (row: ListingRecordRow) => Promise<ListingWithCount>) =>
  (id: number) =>
    projectPageRows(
      listingById(id),
      ([row]) => (row ? decrypt(row) : null),
      listingReadsNeedPrimary,
    );

/** The edit form needs stored values, not the defaults in the page header. */
export const storedListingPart = listingPart(decryptStoredListingWithCount);

const rawListingWithCountPart = listingPart(decryptListingWithCount);

/** Read one listing's stored values without overlaying inherited defaults. */
export const getStoredListingWithCount = async (
  id: number,
): Promise<ListingWithCount | null> =>
  (await getStoredListingsWithCountsByIds([id]))[0] ?? null;

/** Read listing records in newest-first order, with inherited defaults overlaid
 * — the shared tail of the cache's three fetches. */
const getListingsWithCounts = (
  where: ListingWhere,
): Promise<ListingWithCount[]> =>
  openedListingRows(decryptListingWithCount)({ order: "created_desc", where });

const listingsQueryPart = (query: GetListingsQuery) =>
  projectPageRows(
    typedSql<RowsStatement<ListingRecordRow>>(listingReader.statement(query)),
    (rows) => mapParallel(decryptListingWithCount)(rows),
  );

const rawAllListingsPart = () =>
  listingsQueryPart({ order: "created_desc", where: {} });

const LISTINGS_CACHE_TTL_MS = 30_000;
const listingsCache = tableCache(
  tables.listings,
  createKeyedCache<ListingWithCount>({
    allPart: rawAllListingsPart,
    byKeysPart: (slugIndexes) =>
      listingsQueryPart({
        where: { slugIndexes: slugIndexes as BlindIndex[] },
      }),
    fetchByIds: (ids) => getListingsWithCounts({ ids: [...ids] }),
    // The cache keys each listing by its slug index.
    fetchByKeys: (slugIndexes) =>
      getListingsWithCounts({ slugIndexes: slugIndexes as BlindIndex[] }),
    idOf: (listing) => listing.id,
    keyOf: (listing) => listing.slugIndex,
    onePart: rawListingWithCountPart,
    ttlMs: LISTINGS_CACHE_TTL_MS,
  }),
  [
    {
      table: "listing_attendees",
      whenColumns: [...LISTING_AGGREGATE_WRITE_COLUMNS],
    },
    { table: "transfers" },
    { table: "listing_prices" },
    { table: "image_uses" },
    { table: "images" },
  ],
);
const EMPTY_LISTING_IMAGE = imageColumns(null);

const withDayPrices = async (
  row: DecodedRowOf<"listings">,
  provided: DayPrices | undefined,
  projectedImage?: ItemImageColumns,
): Promise<Listing> => {
  const { dayPrices, imageFilenames } = await readPage({
    dayPrices:
      provided === undefined
        ? listingDayPricesPart(row.id)
        : knownPart(provided),
    imageFilenames:
      projectedImage === undefined
        ? listingImagePart(row.id)
        : knownPart(projectedImage),
  });
  return { ...row, ...imageFilenames, dayPrices };
};

/** The values of a new listing from the form input. */
export const newListingValues: (input: ListingInput) => NewRecord<"listings"> =
  newRecordOf(tables.listings, LISTING_FIELDS);

/** Store a new listing, then sync its prices. */
export const createListing = async (input: ListingInput): Promise<Listing> => {
  const row = await records.listings.insert(newListingValues(input));
  await syncListingPrices(row.id);
  await executeBatch(dayCountPriceStatements(row.id, input.dayPrices));
  return withDayPrices(row, input.dayPrices, EMPTY_LISTING_IMAGE);
};

/** Only a line without a daily start takes its day from the sealed listing
 * date. Compare the site day, not the time or the ciphertext. */
export const checkReservedListingDay = async (
  tx: TxScope,
  listingId: number,
  date: string,
): Promise<void> => {
  const day = date
    ? fixedDay(normalizeUtcDatetime(date, "date"), settingsRead.timezone)
    : null;
  const lines = from(tables.listing_attendees)
    .where({ listingId, startAt: null })
    .values((line) => line.id);
  const moved = reservedUnits().where((row) => [
    inQuery(row.listingAttendeeId, lines),
    valued<boolean>(sql`${row.firstDay} IS NOT ${day}`),
  ]);
  if (await existsOn(tx, moved)) {
    throw new TransactionValidationError(t("error.stock_reserved"));
  }
};

/** Date changes must go through the listing record and its reservation check.
 * Null when there is no such listing. */
export const updateListing = async (
  id: number,
  input: Partial<ListingInput> & { date?: never },
): Promise<Listing | null> => {
  const values = rowValuesOf(tables.listings, input);
  const row = await records.listings.update(id, values);
  if (!row) return null;
  await syncListingPrices(row.id);
  if (input.dayPrices !== undefined) {
    await executeBatch(dayCountPriceStatements(row.id, input.dayPrices));
  }
  return withDayPrices(row, input.dayPrices);
};

/** Check whether a slug is already used, optionally excluding one listing. */
export const isSlugTaken = slugTakenIn("listings");

/** Narrow reads must see the same writes as the full listing cache. */
export const listingReadsNeedPrimary = (): boolean =>
  listingsCache.needsPrimary();

/** Clear the listing entity cache. */
export const invalidateListingsCache = (): void => listingsCache.invalidate();

/** All listings for a public batch, decoded the same way as the cache load. */
export const allListingsPart = () => listingsCache.allPart();

/** One listing with inherited defaults, served from cache when warm. */
export const listingWithCountPart = (id: number) => listingsCache.onePart(id);

/** Listings matching a same-batch subquery, served from the full cache when warm. */
export const listingsByIdsQueryPart = (
  ids: ValuesStatement<number>,
): PagePart<ListingWithCount[]> =>
  listingsCache.byQueryPart(() => listingsQueryPart({ where: { ids } }));

/** Listings matching slug blind indexes, primed into the cache on miss. */
export const listingsBySlugIndexesPart = (
  slugIndexes: readonly string[],
): PagePart<(ListingWithCount | null)[]> =>
  listingsCache.byKeysPart(slugIndexes);

/** Read every listing with effective defaults and aggregate projections. */
/* jscpd:ignore-start -- one-line entity cache facade */
export const getAllListings = (): Promise<ListingWithCount[]> =>
  listingsCache.getAll();
/* jscpd:ignore-end */

/** Read every listing keyed by id. */
export const getListingsById = async (): Promise<
  Map<number, ListingWithCount>
> => byId(await getAllListings());

/** Read and decrypt the names of these listings without loading full
 * records. */
export const listingNamesByIds = namesByIds(tables.listings);

/** Read required listings in input order through the shared cache path. */
export const requireListingsWithCountsByIds = async (
  ids: number[],
): Promise<ListingWithCount[]> =>
  (await listingsCache.getByIds(ids)).map((listing, index) =>
    requireValue(listing, `Listing not found: ${ids[index]}`),
  );

/** Read listings in input order, retaining nulls for expected missing rows. */
export const getListingsWithCountsByIds = (
  ids: number[],
): Promise<(ListingWithCount | null)[]> => listingsCache.getByIds(ids);

/** Read one required listing through the shared many-listing path. */
export const requireListingWithCount = async (
  id: number,
): Promise<ListingWithCount> =>
  firstOf(
    await requireListingsWithCountsByIds([id]),
    `Listing not found: ${id}`,
  )[0];

/** Read one listing when absence is expected. */
/* jscpd:ignore-start -- one-line entity cache facade */
export const getListingWithCount = (
  id: number,
): Promise<ListingWithCount | null> => listingsCache.getById(id);
/* jscpd:ignore-end */

/** Read a just-written listing from the primary, or null if it was deleted. */
export const getListingWithCountPrimary = async (
  id: number,
): Promise<ListingWithCount | null> => {
  const row = await queryOnePrimary(listingById(id));
  return row === null ? null : decryptListingWithCount(row);
};

/** Read one listing by its plaintext slug when absence is expected. */
export const getListingWithCountBySlug = byHashedKey(listingsCache);

/** Read listings by slug in input order, retaining nulls for missing rows. */
export const getListingsBySlugs = async (
  slugs: string[],
): Promise<(ListingWithCount | null)[]> => {
  if (slugs.length === 0) return [];
  const slugIndices = await Promise.all(slugs.map(hmacHash));
  return listingsCache.getByKeys(slugIndices);
};
