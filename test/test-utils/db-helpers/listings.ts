import { getListingWithCount } from "#db/listings/records.ts";
import { readRows } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { requireValue } from "#shared/required-value.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  resolveTestGroupIds,
  type TestListingOverrides,
  testListingInput,
} from "#test-utils/factories.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import type { BookAttendeeOpts } from "#test-utils/internal.ts";
import { runWrite } from "#test-utils/raw-db.ts";
import { racedBy } from "#test-utils/record-queries.ts";
import type { Listing, ListingWithCount } from "#types";
import {
  buildCreateListingForm,
  buildUpdateListingForm,
  defaultsSwitchShown,
} from "./listing-forms.ts";
import {
  confirmNamedRecord,
  doAuthenticatedMultipartFormRequest,
} from "./request.ts";

export const allDays: string[] = [...VALID_DAY_NAMES];

/** A minute-precision ISO timestamp one minute in the past — always already
 * closed. The reference `closesAt` value for "registration closed" tests. */
export const pastCloseTime = (): string =>
  new Date(Date.now() - 60000).toISOString().slice(0, 16);

/** Write a test listing's group membership directly (the form helper is
 * single-value, so membership is set via setListingGroups rather than the
 * group_ids checkboxes). No-op for an empty list. */
const applyTestListingGroups = async (
  listingId: number,
  groupIds: number[],
): Promise<void> => {
  if (groupIds.length === 0) return;
  const { setListingGroups } = await import("#db/groups.ts");
  await setListingGroups(listingId, groupIds);
};

/** True when the listing holds a site plan: only a site that builds sites
 *  can hold one, so its fixture is created with site building on. */
const holdsSitePlan = (
  input: Pick<
    ListingInput,
    "assignBuiltSite" | "initialSiteMonths" | "monthsPerUnit"
  >,
): boolean =>
  input.assignBuiltSite === true ||
  (input.monthsPerUnit ?? 0) > 0 ||
  (input.initialSiteMonths ?? 0) > 0;

/** Post one create form as the owner, and read back the listing it made. */
const postCreateForm = (
  form: TestFormValues,
  errorContext: string,
): Promise<ListingWithCount> =>
  doAuthenticatedMultipartFormRequest(
    "/admin/listing",
    form,
    async () => {
      const { getAllListings } = await import("#db/listings/records.ts");
      const listings = await getAllListings();
      return listings[0] as ListingWithCount;
    },
    errorContext,
  );

export const createTestListing = async (
  overrides: TestListingOverrides = {},
): Promise<ListingWithCount> => {
  const input = testListingInput(overrides);
  using _builder = holdsSitePlan(input)
    ? withEnv({ CAN_BUILD_SITES: "true" })
    : undefined;
  // The create form refuses a capacity below the field's declared minimum of
  // 1. A fixture that needs a stored zero-capacity listing — the capacity
  // suites do — submits the form with a bookable capacity and then writes the
  // requested column value directly.
  const formCapacity = Math.max(input.maxAttendees, 1);
  // The page shows the "use defaults" switch only while the site holds a
  // default. A fixture that inherits before any default exists writes the
  // flag directly, the same way.
  const writesDefaultsFlag =
    input.useDefaults === true && !defaultsSwitchShown("owner");
  const listing = await postCreateForm(
    buildCreateListingForm({
      ...input,
      maxAttendees: formCapacity,
      useDefaults: input.useDefaults && !writesDefaultsFlag,
    }),
    "create listing",
  );
  await applyTestListingGroups(listing.id, resolveTestGroupIds(overrides));
  const { execute } = await import("#db/client.ts");
  if (writesDefaultsFlag) {
    await execute(
      sql`UPDATE listings SET use_defaults = 1 WHERE id = ${listing.id}`,
    );
  }
  if (formCapacity !== input.maxAttendees) {
    await execute(
      sql`UPDATE listings SET max_attendees = ${input.maxAttendees} WHERE id = ${listing.id}`,
    );
  }
  return {
    ...listing,
    maxAttendees: input.maxAttendees,
    useDefaults: listing.useDefaults || writesDefaultsFlag,
  };
};

/** Take payments through Stripe and create a paid listing with 50 places at
 * 1000 pence: the setup that most webhook tests share. */
export const createStripeTestListing = async (
  overrides: TestListingOverrides = {},
): Promise<ListingWithCount> => {
  const { setupStripe } = await import("#test-utils/settings.ts");
  await setupStripe();
  return createTestListing({ maxAttendees: 50, unitPrice: 1000, ...overrides });
};

/** A standard listing priced at 500 with room for ten — the fixture behind the
 *  QR-token mint cases and every stats case that needs a priced listing.
 *  `overrides` carry what a case varies besides those two: a capacity, a free
 *  price, or a quantity cap. */
export const createPricedListing = (
  overrides: TestListingOverrides = {},
): Promise<ListingWithCount> =>
  createTestListing({ maxAttendees: 10, unitPrice: 500, ...overrides });

/**
 * Duplicate a listing the way the admin duplicate form does: POST a valid create
 * body to `/admin/listing` carrying the hidden `duplicated_from` field, then
 * return the newly created copy. Mirrors the real flow (the create handler reads
 * `duplicated_from` to copy the source parent's child edges).
 */
export const duplicateTestListing = async (
  sourceId: number,
  overrides: TestListingOverrides = {},
): Promise<ListingWithCount> => {
  const input = testListingInput(overrides);
  const listing = await postCreateForm(
    { ...buildCreateListingForm(input), duplicatedFrom: String(sourceId) },
    "duplicate listing",
  );
  await applyTestListingGroups(listing.id, resolveTestGroupIds(overrides));
  return listing;
};

export const updateTestListing = async (
  listingId: number,
  updates: Partial<Omit<ListingInput, "groupIds">> & {
    groupId?: number;
    groupIds?: number[];
  },
): Promise<Listing> => {
  const existing = requireValue(
    await getListingWithCount(listingId),
    `Listing not found: ${listingId}`,
  );
  const { setListingGroups } = await import("#db/groups.ts");
  const { listingGroups } = await import("#db/groups/table.ts");
  // The real edit form carries membership as pre-checked group_ids checkboxes;
  // the form helper omits them. Resolve the intended set (requested change, else
  // current membership) and submit its first id so the handler preserves
  // membership during the request (e.g. its group-cap overflow check sees the
  // group). Re-apply the full set afterwards for multi-group cases.
  const previousGroups = await listingGroups.getIds(listingId);
  const groupIds =
    updates.groupId !== undefined || updates.groupIds !== undefined
      ? resolveTestGroupIds(updates)
      : previousGroups;
  const form = buildUpdateListingForm(updates, existing);
  const formWithGroups =
    groupIds.length > 0 ? { ...form, groupIds: String(groupIds[0]) } : form;
  const result = await doAuthenticatedMultipartFormRequest(
    `/admin/listing/${listingId}/edit`,
    formWithGroups,
    async () => (await getListingWithCount(listingId)) as ListingWithCount,
    "update listing",
  );
  await setListingGroups(listingId, groupIds);
  return result;
};

const changeListingStatus =
  (action: "deactivate" | "reactivate") =>
  async (listingId: number): Promise<void> => {
    const listing = requireValue(
      await getListingWithCount(listingId),
      `Listing not found: ${listingId}`,
    );
    return confirmNamedRecord(
      `/admin/listing/${listingId}/${action}`,
      listing.name,
      `${action} listing`,
    );
  };

export const deactivateTestListing = changeListingStatus("deactivate");
export const reactivateTestListing = changeListingStatus("reactivate");

/** Create a listing, then deactivate it through the admin form. */
export const createDeactivatedTestListing = async (
  overrides: TestListingOverrides,
): Promise<Pick<ListingWithCount, "id" | "name">> => {
  const { id, name } = await createTestListing(overrides);
  await deactivateTestListing(id);
  return { id, name };
};

/** A second form POST would wait for the transaction that the test paused. */
export const racedByListingDelete = <T>(
  id: number,
  submit: () => Promise<T>,
): Promise<T> =>
  racedBy(() => runWrite(sql`DELETE FROM listings WHERE id = ${id}`), submit);

/** Delete a listing the way the admin's confirmed delete form does. */
export const deleteTestListing = (
  listing: Pick<ListingWithCount, "id" | "name">,
): Promise<void> =>
  confirmNamedRecord(
    `/admin/listing/${listing.id}/delete`,
    listing.name,
    "delete listing",
  );

export const createDailyTestListing = (overrides: TestListingOverrides = {}) =>
  createTestListing({
    bookableDays: allDays,
    listingType: "daily",
    maxAttendees: 10,
    maximumDaysAfter: 60,
    minimumDaysBefore: 0,
    ...overrides,
  });

/** The bookable start dates for a listing, with holidays already loaded and the
 *  listing row already fetched with its counts — the fix to the repeated
 *  three-import + two-call dance that surfaced across the parents-,
 *  parents-e2e, and listing-qr-admin suites. Returns sorted YYYY-MM-DD
 *  strings (see {@link getBookableStartDates}). */
export const bookableStartDates = async (
  listingId: number,
): Promise<string[]> => {
  const { getBookableStartDates } = await import("#shared/dates.ts");
  const { getActiveHolidays } = await import("#db/holidays.ts");
  return getBookableStartDates(
    (await getListingWithCount(listingId))!,
    await getActiveHolidays(),
  );
};

/** The minimal valid edit form for a switch to booked by the day: the fields
 * the real form always submits, at the listing's stored values. Each ticked
 * day is one field, as a browser sends a checkbox group. */
export const dailySwitchForm = (
  listing: Pick<ListingWithCount, "maxAttendees" | "name" | "slug">,
  extra: TestFormValues,
): TestFormValues => ({
  bookableDays: allDays,
  durationDays: "1",
  listingType: "daily",
  maxAttendees: String(listing.maxAttendees),
  maximumDaysAfter: "90",
  maxPrice: "100.00",
  maxQuantity: "1",
  minimumDaysBefore: "1",
  minQuantity: "1",
  name: listing.name,
  slug: listing.slug,
  thankYouUrl: "https://example.com",
  unitPrice: "0",
  ...extra,
});

/** A listing holding one booking. */
export const listingWithOneBooking = async (
  overrides: TestListingOverrides,
  booking: BookAttendeeOpts,
): Promise<ListingWithCount> => {
  const { bookAttendee } = await import(
    "#test-utils/db-helpers/attendee-payments.ts"
  );
  const listing = await createTestListing(overrides);
  await bookAttendee(listing, booking);
  return listing;
};

/** A listing holding two undated bookings: one row of 2 places, one row of 3.
 * The daily switch's assign flow dates both in one step. */
export const listingWithTwoUndatedBookings = async (
  overrides: TestListingOverrides = {},
): Promise<ListingWithCount> => {
  const { bookAttendee } = await import(
    "#test-utils/db-helpers/attendee-payments.ts"
  );
  const listing = await createTestListing({ maxAttendees: 10, ...overrides });
  await bookAttendee(listing, { quantity: 2 });
  await bookAttendee(listing, {
    email: "y@example.com",
    name: "Y",
    quantity: 3,
  });
  return listing;
};

/** The name of every listing now in the database. What a backup or restore test
 * checks to see which listings survived. */
export const storedListingNames = async (): Promise<string[]> =>
  (await readRows(from(tables.listings).sortedBy("id").pick("name"))).map(
    ({ name }) => name,
  );
