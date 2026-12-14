/**
 * valibot schemas mirroring the JSON API response shapes, for validating
 * responses in tests. Keeping them here lets every API test assert against one
 * canonical shape instead of re-deriving it (hand-rolled key checks or casts).
 */

import { mapValues } from "@std/collections/map-values";
import * as v from "valibot";
import {
  ApiQuantitySchema,
  PACKAGE_BOOKING_FIELDS,
} from "#routes/api/request-schemas.ts";
import { snakeCaseKeys } from "#shared/column-names.ts";
import {
  mergeListingFields,
  storedListingFields,
} from "#shared/listing-fields.ts";
import { GROUP_FIELDS } from "#shared/records/group-fields.ts";
import { byFieldKey } from "#shared/rest/field-specs.ts";
import { fieldValueSchema } from "#shared/rest/field-values.ts";
import { IsoDateSchema } from "#shared/validation/date-string.ts";
import { EmailSchema } from "#shared/validation/email.ts";
import { DayPricesSchema, MAX_DURATION_DAYS } from "#types";

/**
 * Shape of a public listing as returned by the JSON API (mirrors the production
 * `PublicListing` type from `#routes/api/public-listing.ts`). `strictObject` rejects any
 * unexpected key, so a leaked internal field (id, max_attendees, hidden, …)
 * fails the parse. JSON object keys are strings, so `dayPrices` is keyed by
 * string here. `entriesFromList` groups same-typed fields to keep it compact.
 */
type PublicListingBase = {
  availableDates?: string[] | undefined;
  canPayMore: boolean;
  date: string | null;
  description: string;
  fields: string;
  imageAltText: string | null;
  imageUrl: string | null;
  isClosed: boolean;
  isSoldOut: boolean;
  listingType: string;
  location: string | null;
  maxPrice: number;
  maxPurchasable: number;
  name: string;
  nonTransferable: boolean;
  purchaseOnly: boolean;
  slug: string;
  unitPrice: number;
};

type PublicListingOutput =
  | (PublicListingBase & { customisableDays: false })
  | (PublicListingBase & {
      customisableDays: true;
      dayPrices: Record<string, number>;
    });

type PublicListingDetailOutput = PublicListingOutput & {
  children?: PublicListingOutput[] | undefined;
};

/** The dates something is free on, as every surface builds them: a calendar
 * walked once, so no date is offered twice. */
const OfferedDates: v.GenericSchema<unknown, string[]> = v.pipe(
  v.array(IsoDateSchema),
  v.check((dates) => new Set(dates).size === dates.length),
);

const publicListingEntries = {
  ...v.entriesFromList(
    ["description", "fields", "listingType", "name", "slug"],
    v.string(),
  ),
  ...v.entriesFromList(["maxPrice", "maxPurchasable", "unitPrice"], v.number()),
  ...v.entriesFromList(
    ["canPayMore", "isClosed", "isSoldOut", "nonTransferable", "purchaseOnly"],
    v.boolean(),
  ),
  ...v.entriesFromList(
    ["date", "imageAltText", "imageUrl", "location"],
    v.nullable(v.string()),
  ),
  availableDates: v.optional(OfferedDates),
};

/**
 * Which surfaces send the dates a listing is free on. Browsing never asks for
 * them, so no listing in a list carries them. A listing on its own page — and
 * an add-on published under one — carries them exactly when it is sold by the
 * day. Written against an unknown shape so the rule can sit on either arm of
 * the union below, whatever extra fields the surface adds.
 */
const datesRule =
  (surface: "never" | "whenDaily") =>
  <T>(listing: T): boolean => {
    const { availableDates, listingType } = listing as {
      availableDates?: unknown;
      listingType?: unknown;
    };
    const hasDates = availableDates !== undefined;
    return surface === "never"
      ? !hasDates
      : hasDates === (listingType === "daily");
  };

/** A public listing, plus whatever extra the surface adds. A listing sold by
 * the day always prices its day counts, and one sold by the unit never does,
 * so the two are told apart by the flag itself. */
const publicListing = <E extends v.ObjectEntries>(
  extra: E,
  surface: "never" | "whenDaily",
) =>
  v.union([
    v.pipe(
      v.strictObject({
        ...publicListingEntries,
        ...extra,
        customisableDays: v.literal(false),
      }),
      v.check(datesRule(surface)),
    ),
    v.pipe(
      v.strictObject({
        ...publicListingEntries,
        ...extra,
        customisableDays: v.literal(true),
        // The same shape the prices are stored in, so a day count the system
        // could never price is refused here too.
        dayPrices: DayPricesSchema,
      }),
      v.check(datesRule(surface)),
    ),
  ]);

/** A listing as a browsing caller sees it: the list endpoint never asks for
 * the dates a listing is free on. */
export const PublicListingSchema: v.GenericSchema<
  unknown,
  PublicListingOutput
> = publicListing({}, "never");

/** A listing on a page of its own, or an add-on published under one: sold by
 * the day means the dates come with it. */
const DatedListingSchema: v.GenericSchema<unknown, PublicListingOutput> =
  publicListing({}, "whenDaily");

/**
 * A listing as the API returns it on its own page, where a parent also carries
 * the add-ons a buyer must choose from. An add-on cannot itself have add-ons —
 * the app does not offer two levels of nesting — so this shape is one deep.
 */
export const PublicListingDetailSchema: v.GenericSchema<
  unknown,
  PublicListingDetailOutput
> = publicListing(
  {
    // Left out entirely when a listing has no add-ons, rather than sent empty.
    children: v.optional(v.pipe(v.array(DatedListingSchema), v.nonEmpty())),
  },
  "whenDaily",
);

/**
 * Shape of a listing as returned by the admin JSON API (mirrors the production
 * `AdminListing` type). Written out by hand rather than derived from
 * `toAdminListing`, so it can catch a change that both the function and its
 * documented example would make together. `strictObject` rejects any
 * unexpected key, which is what keeps the internal `slug_index` out of every
 * admin response.
 */
export const AdminListingSchema: v.GenericSchema = v.strictObject({
  ...v.entriesFromList(
    [
      "attachment_name",
      "attachment_url",
      "created",
      "date",
      "description",
      "fields",
      "image_alt_text",
      "image_thumb_url",
      "image_url",
      "listing_type",
      "location",
      "name",
      "recurring_interval",
      "slug",
      "thank_you_url",
      "webhook_url",
    ],
    v.string(),
  ),
  book_now_text: v.string(),
  ...v.entriesFromList(
    [
      "attendee_count",
      "cost",
      "duration_days",
      "id",
      "income",
      "initial_site_months",
      "max_attendees",
      "max_price",
      "max_quantity",
      "maximum_days_after",
      "minimum_days_before",
      "min_quantity",
      "months_per_unit",
      "profit",
      "recurring_price",
      "sort_order",
      "tickets_count",
      "unit_price",
    ],
    v.number(),
  ),
  ...v.entriesFromList(
    [
      "active",
      "assign_built_site",
      "bookable_alone",
      "can_pay_more",
      "customisable_days",
      "hidden",
      "non_transferable",
      "purchase_only",
      "use_defaults",
      "uses_logistics",
    ],
    v.boolean(),
  ),
  /** The attribute options the listing selects, added to every admin
   * response. */
  attribute_option_ids: v.array(v.number()),
  bookable_days: v.array(v.string()),
  /** The categories the listing belongs to, added when Categories is on. */
  category_ids: v.array(v.number()),
  closes_at: v.nullable(v.string()),
  day_prices: v.record(v.string(), v.number()),
  /** The groups the listing is in, added to every admin response. */
  group_ids: v.array(v.number()),
});

const NonEmpty: v.GenericSchema<string, string> = v.pipe(
  v.string(),
  v.trim(),
  v.nonEmpty(),
);
const Slug: v.GenericSchema<string, string> = v.pipe(v.string(), v.slug());
const wholeNumberAtLeast = (min: number): v.GenericSchema<number, number> =>
  v.pipe(v.number(), v.integer(), v.minValue(min));
const AtLeastOne = wholeNumberAtLeast(1);
/** A number of days somebody could really book, as the stored day prices are
 * bounded to. */
const BookableDays: v.GenericSchema<number, number> = v.pipe(
  AtLeastOne,
  v.maxValue(MAX_DURATION_DAYS),
);
/** A price in minor units. Zero is a real price — a free item is a thing the
 * system sells — so only a negative one is wrong. */
const Price = wholeNumberAtLeast(0);

/** A bundle lists each of its parts once: a listing can only be in a group
 * once, and two listings cannot share a slug. */
const oneEntryPerSlug = <T extends { slug: string }>(entries: T[]): boolean =>
  new Set(entries.map((entry) => entry.slug)).size === entries.length;

/**
 * A published add-on, as a package member's `children` carry it. It is a public
 * listing, plus the values a caller has to be able to act on: a name and slug
 * to choose it by, a price, and room to actually book it.
 */
const PublishedChildSchema: v.GenericSchema<unknown, { slug: string }> =
  v.intersect([
    DatedListingSchema,
    v.object({
      // An add-on may be sold without a description, like the bundle itself.
      description: v.string(),
      // An empty list is the real "name and email only" setting.
      fields: v.string(),
      listingType: NonEmpty,
      maxPrice: Price,
      // Room for none is real: a sold-out add-on is published with a capacity of
      // zero. The add-on a booking chooses is checked for room separately.
      maxPurchasable: v.pipe(v.number(), v.integer(), v.minValue(0)),
      name: NonEmpty,
      slug: Slug,
      unitPrice: Price,
    }),
  ]);

/**
 * One member of a package bundle as `GET /api/packages/:slug` returns it. The
 * quantity is how many of that listing one bundle includes, so it is never
 * zero, and the slug has to be one a caller can actually ask for.
 */
const uniqueBySlugList = <T extends v.GenericSchema<unknown, { slug: string }>>(
  item: T,
): v.OptionalSchema<v.GenericSchema, undefined> =>
  v.optional(v.pipe(v.array(item), v.nonEmpty(), v.check(oneEntryPerSlug)));

const uniqueByField = <T>(
  item: v.GenericSchema<unknown, T>,
  key: (value: T) => unknown,
): v.GenericSchema =>
  v.pipe(
    v.array(item),
    v.check((items) => new Set(items.map(key)).size === items.length),
  );

const PackageMemberSchema: v.GenericSchema<unknown, { slug: string }> =
  v.strictObject({
    children: uniqueBySlugList(PublishedChildSchema),
    name: NonEmpty,
    quantity: AtLeastOne,
    slug: Slug,
  });

/** The questions a bundle asks, as the endpoint merges them: known names only,
 * always in the same order. Reading it back through the merge is how we know
 * this is a list it could have produced. */
const MergedContactFields: v.GenericSchema<string, string> = v.pipe(
  v.string(),
  v.check(
    (fields) => mergeListingFields([storedListingFields(fields)]) === fields,
  ),
);

const packageBundleEntries = {
  // Left out entirely when a bundle has no dates, rather than sent empty.
  availableDates: v.optional(v.pipe(OfferedDates, v.nonEmpty())),
  // A bundle may be sold without a description; the operator chooses.
  description: v.string(),
  // An empty list is the real "name and email only" setting.
  fields: MergedContactFields,
  maxPurchasable: AtLeastOne,
  members: uniqueBySlugList(PackageMemberSchema),
  // The members' minimums' whole-bundle floor: with `maxPurchasable` it is
  // the whole valid range, so a caller never posts a count the fold refuses.
  minimum: AtLeastOne,
  name: NonEmpty,
  slug: Slug,
};

/**
 * A package bundle as `GET /api/packages/:slug` returns it. Every string a
 * caller reads or reuses must be filled in, and a bundle nobody can buy
 * (`maxPurchasable` of zero) is not something the documentation should show.
 *
 * A bundle carries exactly one way of pricing it — one price, or a price per
 * number of days — so a response showing both, or neither, would leave a
 * caller unable to say what the bundle costs.
 */
export const PackageResponseSchema: v.GenericSchema = v.union([
  v.strictObject({ ...packageBundleEntries, priceMinor: Price }),
  v.strictObject({
    ...packageBundleEntries,
    // An empty list is the endpoint's way of saying no length can be booked
    // right now, so it is a real answer rather than a missing one.
    dayCounts: uniqueByField(
      v.strictObject({ days: BookableDays, priceMinor: Price }),
      ({ days }) => days,
    ),
  }),
]);

/** The value forms that a package booking key takes. */
type PackageBookingForm =
  (typeof PACKAGE_BOOKING_FIELDS)[keyof typeof PACKAGE_BOOKING_FIELDS]["value"]["form"];

/** How a documented example must fill each value form. A digit string spells
 *  a number, as the endpoint reads it. */
const EXAMPLE_VALUES: Record<PackageBookingForm, v.GenericSchema> = {
  date: IsoDateSchema,
  list_of: v.array(v.unknown()),
  text: NonEmpty,
  whole_number: ApiQuantitySchema,
};

/** One documented key as an example fills it. A key that the docs mark
 *  required must be there. */
const exampleEntry = (field: {
  required?: boolean;
  value: { form: PackageBookingForm };
}): v.GenericSchema =>
  field.required
    ? EXAMPLE_VALUES[field.value.form]
    : v.optional(EXAMPLE_VALUES[field.value.form]);

/**
 * A booking request as `POST /api/packages/:slug/book` accepts it, built from
 * the endpoint's own key table. Which contact keys a booking must fill in is
 * checked against the package's own `fields` list, not here. The email goes
 * through the app's own email schema, because the documented package asks
 * for one.
 */
export const PackageBookRequestSchema: v.GenericSchema = v.strictObject({
  ...mapValues(PACKAGE_BOOKING_FIELDS, exampleEntry),
  email: EmailSchema,
});

/** Every group field under its own value rule and its wire name, so the
 *  shape cannot fall behind the field list. */
const groupEntries = {
  ...snakeCaseKeys(byFieldKey(GROUP_FIELDS, fieldValueSchema)),
  id: AtLeastOne,
  slug: Slug,
};

/** One priced member of a package group, as the admin API hydrates it. Only a
 * member with repriced spans carries `day_prices`. */
const AdminPackageMemberSchema = v.strictObject({
  // Present only on a member with repriced spans: the API leaves it out
  // rather than sending an empty map. The spans themselves follow the shape
  // they are stored in.
  day_prices: v.optional(
    v.pipe(
      DayPricesSchema,
      v.check((spans) => Object.keys(spans).length > 0),
    ),
  ),
  listing_id: v.pipe(v.number(), v.integer(), v.minValue(1)),
  price: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  quantity: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

/**
 * A group as the admin API returns it. A package group also carries the
 * members it prices, which the API adds to every package response — an empty
 * list when no member has an override — so the two shapes are told apart by
 * the flag itself.
 */
export const AdminGroupSchema: v.GenericSchema = v.union([
  v.strictObject({ ...groupEntries, is_package: v.literal(false) }),
  v.strictObject({
    ...groupEntries,
    is_package: v.literal(true),
    package_members: uniqueByField(
      AdminPackageMemberSchema,
      ({ listing_id }) => listing_id,
    ),
  }),
]);

const publicCategoryBaseEntries = {
  description: v.string(),
  name: NonEmpty,
  slug: Slug,
  url: v.pipe(v.string(), v.startsWith("/category/")),
};

const PublicCategoryBaseSchema: v.GenericSchema = v.strictObject(
  publicCategoryBaseEntries,
);

/** One category in `GET /api/categories` — tree order, no internal IDs. */
export const PublicCategorySummarySchema: v.GenericSchema = v.strictObject({
  ...publicCategoryBaseEntries,
  depth: Price,
  parentSlug: v.nullable(Slug),
});

const PublicCategoryGroupSchema: v.GenericSchema = v.strictObject({
  description: v.string(),
  name: NonEmpty,
  slug: Slug,
  url: v.pipe(v.string(), v.startsWith("/ticket/")),
});

type PublicCategoryDetailOutput = {
  children: unknown[];
  description: string;
  groups: unknown[];
  listings: PublicListingOutput[];
  name: string;
  parentSlug: string | null;
  slug: string;
  url: string;
};

/** One category in `GET /api/categories/:slug` with children, groups, and listings. */
export const PublicCategoryDetailSchema: v.GenericSchema<
  unknown,
  PublicCategoryDetailOutput
> = v.strictObject({
  ...publicCategoryBaseEntries,
  children: v.array(PublicCategoryBaseSchema),
  groups: v.array(PublicCategoryGroupSchema),
  listings: v.array(PublicListingSchema),
  parentSlug: v.nullable(Slug),
});
