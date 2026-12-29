/** Narrow listing reads for catalogs and admin pages. */

import { liveTicketLine } from "#db/attendees/ticket-lines.ts";
import {
  type PagePart,
  pageRows,
  projectPageRows,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { groupNamesPart } from "#db/groups.ts";
import { readOneRow } from "#db/read.ts";
import {
  and,
  type Expr,
  equal,
  inQuery,
  literal,
  not,
  notInQuery,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node, Where } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import type { CatalogSourceListing } from "#shared/external-order.ts";
import {
  type ResolvableListing,
  resolveListingDate,
  resolveListingDefaults,
} from "#shared/listing-defaults.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Listing } from "#types";
import { listingReadsNeedPrimary } from "./records.ts";
import { LISTING_ORDER_SQL, LISTING_ROW } from "./select.ts";

/** The narrow listing shape used by listing and attribute pickers. */
export type ListingOption = Pick<
  DecodedRowOf<"listings">,
  "active" | "id" | "name"
>;

export type ListingOfferFlags = Pick<
  Listing,
  "active" | "assignBuiltSite" | "hidden" | "monthsPerUnit" | "purchaseOnly"
>;

type ListingPickerRow = ListingOfferFlags & { name: string };

/** The columns that decide whether one listing can be offered. */
const OFFER_FLAG_COLUMNS = [
  "active",
  "assignBuiltSite",
  "hidden",
  "monthsPerUnit",
  "purchaseOnly",
] as const;

/* jscpd:ignore-start -- static data, not code */
const LISTING_CHOICE_COLUMNS = [
  "id",
  "name",
  "active",
  "sortOrder",
  "listingType",
  "date",
  "bookableDays",
  "customisableDays",
  "durationDays",
  "maximumDaysAfter",
  "minimumDaysBefore",
] as const;
/* jscpd:ignore-end */

const ATTENDEE_LISTING_COLUMNS = [
  ...LISTING_CHOICE_COLUMNS,
  "assignBuiltSite",
  "location",
  "purchaseOnly",
] as const;

export type AttendeeBrowserListing = Pick<
  Listing,
  (typeof ATTENDEE_LISTING_COLUMNS)[number]
>;

const newestListings = from(tables.listings).orderBy(() => [
  LISTING_ORDER_SQL.created_desc,
]);

export const listingOptionsPart = () =>
  pageRows(
    newestListings.pick("id", "name", "active"),
    listingReadsNeedPrimary,
  );

const listingDefaultsForPage = () => {
  const defaults = settingsRead.listingDefaults;
  const logistics = settingsRead.features.logistics;
  return <Row extends ResolvableListing>(row: Row) =>
    resolveListingDefaults(row, defaults, logistics);
};

/** A deleted or concealed listing supplies no redirect, even with a site default. */
export const listingThankYouPart = (id: number | Expr<number | null>) =>
  projectPageRows(
    from(tables.listings)
      .where((listing) => equal(listing.id, id))
      .pick("useDefaults", "thankYouUrl"),
    ([row]) => (row ? listingDefaultsForPage()(row).thankYouUrl.trim() : ""),
    listingReadsNeedPrimary,
  );

/** A listing can supply several lines. Read its webhook only once. */
export const resendWebhookPart = (attendeeId: number) => {
  const ids = from(tables.listing_attendees)
    .where((line) => [equal(line.attendeeId, attendeeId), liveTicketLine(line)])
    .values((line) => line.listingId);
  return projectPageRows(
    from(tables.listings)
      .where((listing) => inQuery(listing.id, ids))
      .pick("useDefaults", "webhookUrl"),
    (rows) => {
      const resolve = listingDefaultsForPage();
      return rows.some((row) => resolve(row).webhookUrl);
    },
    listingReadsNeedPrimary,
  );
};

/** Both pickers sort daily listings by their effective bookable dates. */
const effectiveListingChoices = <Row extends ResolvableListing>(
  rows: Row[],
): Omit<Row, "useDefaults">[] => {
  const resolve = listingDefaultsForPage();
  return rows.map((row) => {
    const { useDefaults: _resolved, ...choice } = resolve(
      resolveListingDate(row),
    );
    return choice;
  });
};

/** The choices that match a condition, with their effective bookable dates. */
export const listingChoicesPart = (where: Where<Node<"listings">>) =>
  projectPageRows(
    newestListings.where(where).pick(...LISTING_CHOICE_COLUMNS, "useDefaults"),
    effectiveListingChoices,
    listingReadsNeedPrimary,
  );

/** Each picker needs all group names but a different set of listing fields. */
export const listingAndGroupParts = <T>(listings: PagePart<T>) => ({
  groups: groupNamesPart(),
  listings,
});

export const readListingAndGroupChoices = <T>(listings: PagePart<T>) =>
  readPage(listingAndGroupParts(listings));

/** Every listing in id order. */
const listingsInIdOrder = from(tables.listings).sortedBy("id");

/** Read the choices and their sort fields for the admin item picker. */
const listingLinkRows = listingsInIdOrder.pick(...LISTING_CHOICE_COLUMNS);
export const listingLinkPart = () =>
  pageRows(listingLinkRows, listingReadsNeedPrimary);

/** Read the flags that decide whether one listing can be offered. */
export const getListingOfferFlags = async (
  id: number,
): Promise<ListingOfferFlags | undefined> => {
  const row = await readOneRow(
    from(tables.listings)
      .where({ id })
      .pick(...OFFER_FLAG_COLUMNS),
  );
  return row ?? undefined;
};

const pickerRows = listingsInIdOrder.pick("id", "name", ...OFFER_FLAG_COLUMNS);

const pickerNames = (rows: (ListingPickerRow & { id: number })[]) =>
  new Map(rows.map(({ id, ...listing }) => [id, listing] as const));

export const listingPickerNamesPart = () =>
  projectPageRows(pickerRows, pickerNames, listingReadsNeedPrimary);

export const getListingPickerNames = () => readPart(listingPickerNamesPart());

const catalogVisible = (hiddenDefault: boolean | undefined): Expr<boolean> => {
  const shown = equal(LISTING_ROW.hidden, literal(0));
  if (hiddenDefault === undefined) return shown;
  const inheriting = and(
    equal(LISTING_ROW.useDefaults, literal(1)),
    equal(LISTING_ROW.monthsPerUnit, literal(0)),
  );
  return hiddenDefault ? and(shown, not(inheriting)) : or(inheriting, shown);
};

const publicListings = () =>
  from(tables.listings).where(() => [
    equal(LISTING_ROW.active, literal(1)),
    catalogVisible(settingsRead.listingDefaults.hidden),
  ]);

/** A required child needs its own sale option to get a public link. */
const standaloneListings = () =>
  publicListings().where(() => [
    or(
      equal(LISTING_ROW.bookableAlone, literal(1)),
      notInQuery(
        LISTING_ROW.id,
        from(tables.listing_parents).values((edge) => edge.childListingId),
      ),
    ),
  ]);

/** Count active, visible listings, respecting the default hidden setting. */
export const countPublicListings = async (): Promise<number> => {
  const rows = await readPart(
    pageRows(
      typedSql<RowsStatement<{ n: number }>>(
        sql`SELECT COUNT(*) AS n FROM (${publicListings().values((listing) => listing.id)})`,
      ),
      listingReadsNeedPrimary,
    ),
  );
  return Number(requireValue(rows[0], "Missing public listing count").n);
};

export const sitemapListingsPart = () =>
  pageRows(
    standaloneListings()
      .orderBy(() => [LISTING_ORDER_SQL.created_desc])
      .pick("slug"),
    listingReadsNeedPrimary,
  );

/** The external widget cannot collect site details for a built-site plan. */
export const catalogListingsPart = (): PagePart<CatalogSourceListing[]> =>
  projectPageRows(
    standaloneListings()
      .where({ assignBuiltSite: 0 })
      .pick(
        "id",
        "slug",
        "name",
        "unitPrice",
        "listingType",
        "customisableDays",
        "canPayMore",
      ),
    (rows) => rows.map((row) => ({ active: true, hidden: false, ...row })),
    listingReadsNeedPrimary,
  );
