// effects: pure
/**
 * Five stored dimensions determine a listing's type. It has no type column:
 *
 *   daily        listing_type === "daily"
 *   dated        date field non-empty
 *   purchaseable purchase_only (the "No check-in" flag)
 *   logistics    uses_logistics
 *   subscribed   recurring_price > 0
 *
 * A listing that matches no named template is "Custom": full form, no fields
 * hidden.
 */

import { VALID_DAY_NAMES } from "#shared/dates/day-names.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Listing } from "#types";

export type TemplateId =
  | "day-pass"
  | "donation"
  | "hireable-item"
  | "online-digital"
  | "one-off-event"
  | "physical-product"
  | "subscription"
  | "weekly-event";

/** The words a listing form uses for the thing it sells and the person who
 *  buys it. Templates with the same vocabulary share one context. */
export type ListingCopyContext =
  | "donation"
  | "hire"
  | "item"
  | "subscription"
  | "ticket";

/* jscpd:ignore-start -- static string literal unions, not code */
/** Sprite symbol shown on a named listing template's picker card. */
export type ListingTemplateIcon =
  | "calendar-check"
  | "calendar-days"
  | "heart"
  | "key-round"
  | "package"
  | "party-popper"
  | "repeat"
  | "ticket";

/** Form field keys seeded by a named listing template. */
export type ListingSeedKey =
  | "bookableDays"
  | "canPayMore"
  | "durationDays"
  | "fields"
  | "listingType"
  | "maximumDaysAfter"
  | "minimumDaysBefore"
  | "purchaseOnly"
  | "recurringInterval"
  | "usesLogistics";
/* jscpd:ignore-end */

/** Initial create-form values seeded by a named listing template. */
export type ListingTemplateSeed = Partial<Record<ListingSeedKey, string>>;

/** A site feature that a template needs before the picker offers it. */
export type TemplateRequirement = "logistics" | "subscriptions";

export type Dimensions = {
  daily: boolean;
  dated: boolean;
  logistics: boolean;
  purchaseable: boolean;
  subscribed: boolean;
};

/** Undefined means "do not care". */
export type TemplateSignature = {
  daily?: boolean;
  /** Only checked when daily is pinned false. */
  dated?: boolean;
  logistics?: boolean;
  purchaseable?: boolean;
  subscribed: boolean;
};

export type ListingTemplate = {
  /** Whether the create form collects pictures before the listing exists. */
  collectsImages: boolean;
  copyContext: ListingCopyContext;
  /** i18n key for the picker card description. */
  description: string;
  /** Recorded guide slug for this template's create form. */
  guideSlug: string;
  icon: ListingTemplateIcon;
  id: TemplateId;
  /** i18n key for the picker card title. */
  label: string;
  /** Whether the form offers the listing's location box. A physical or digital
   *  item, a donation, and a subscription have no place to show. */
  location: boolean;
  /** Storefront-first card position in the new-listing picker. */
  pickerOrder: number;
  requires: TemplateRequirement | null;
  seed: ListingTemplateSeed;
  signature: TemplateSignature;
};

const ALL_BOOKABLE_DAYS = VALID_DAY_NAMES.join(",");

/** A purchase-only, non-dated product seed: the buyer pays, nothing is
 *  checked in, and the form collects exactly the given contact fields. */
const purchaseSeed = (fields: string): ListingTemplateSeed => ({
  fields,
  listingType: "standard",
  purchaseOnly: "1",
  usesLogistics: "",
});

/** A checked-in seed booked on a day the buyer picks from the given days. */
const dailySeed = (bookableDays: string): ListingTemplateSeed => ({
  bookableDays,
  durationDays: "1",
  fields: "email",
  listingType: "daily",
  maximumDaysAfter: "90",
  minimumDaysBefore: "1",
  purchaseOnly: "",
  usesLogistics: "",
});

/** One picker entry's facts and dimension signature. The i18n keys derive
 *  from the id (`template_<id>` / `template_<id>_description`). The exact
 *  keys are pinned in test/shared/listing-templates.test.ts. */
const listingTemplateEntry = (
  id: TemplateId,
  spec: {
    collectsImages?: boolean;
    copyContext: ListingCopyContext;
    guideSlug: string;
    icon: ListingTemplateIcon;
    location?: boolean;
    pickerOrder: number;
    requires: TemplateRequirement | null;
    seed: ListingTemplateSeed;
  },
  signature: TemplateSignature,
): ListingTemplate => {
  const label = `listings_table.template_${id.replaceAll("-", "_")}`;
  return {
    collectsImages: spec.collectsImages ?? false,
    copyContext: spec.copyContext,
    description: `${label}_description`,
    guideSlug: spec.guideSlug,
    icon: spec.icon,
    id,
    label,
    location: spec.location ?? true,
    pickerOrder: spec.pickerOrder,
    requires: spec.requires,
    seed: spec.seed,
    signature,
  };
};

/** Booked on a day the buyer picks, and checked in. */
const DAILY: TemplateSignature = {
  daily: true,
  logistics: false,
  purchaseable: false,
  subscribed: false,
};

/** Bought, with nothing to check in and nothing dated. */
const PURCHASABLE: TemplateSignature = {
  daily: false,
  dated: false,
  logistics: false,
  purchaseable: true,
  subscribed: false,
};

/** The picker's listing templates. Some pairs share one signature, because
 *  the model has no dimension that tells them apart: weekly-event and
 *  day-pass, and online-digital, physical-product and donation. Only the
 *  picker card, its copy, and the create form's seed differ.
 *
 *  Entry ORDER pins inference precedence. matchesSignature returns the first
 *  match, so the template that a shared signature infers comes first.
 *  `pickerOrder` sets the storefront-first picker card order. */
/* jscpd:ignore-start -- declarative listing template table, not code */
export const LISTING_TEMPLATES: readonly ListingTemplate[] = [
  listingTemplateEntry(
    "one-off-event",
    {
      copyContext: "ticket",
      guideSlug: "create-an-event",
      icon: "party-popper",
      pickerOrder: 3,
      requires: null,
      seed: {
        fields: "email",
        listingType: "standard",
        purchaseOnly: "",
        usesLogistics: "",
      },
    },
    {
      daily: false,
      dated: true,
      logistics: false,
      purchaseable: false,
      subscribed: false,
    },
  ),
  listingTemplateEntry(
    "weekly-event",
    {
      copyContext: "ticket",
      guideSlug: "create-a-weekly-class",
      icon: "calendar-check",
      pickerOrder: 4,
      requires: null,
      // One day ticked, so the operator picks the day the class runs.
      seed: dailySeed(VALID_DAY_NAMES[0]),
    },
    DAILY,
  ),
  listingTemplateEntry(
    "day-pass",
    {
      copyContext: "ticket",
      guideSlug: "create-a-day-pass",
      icon: "calendar-days",
      pickerOrder: 5,
      requires: null,
      seed: dailySeed(ALL_BOOKABLE_DAYS),
    },
    DAILY,
  ),
  listingTemplateEntry(
    "online-digital",
    {
      copyContext: "item",
      guideSlug: "create-a-digital-product",
      icon: "ticket",
      location: false,
      pickerOrder: 2,
      requires: null,
      seed: purchaseSeed("email"),
    },
    PURCHASABLE,
  ),
  listingTemplateEntry(
    "hireable-item",
    {
      copyContext: "hire",
      guideSlug: "create-a-hireable-item",
      icon: "key-round",
      pickerOrder: 6,
      requires: "logistics",
      seed: {
        ...dailySeed(ALL_BOOKABLE_DAYS),
        fields: "email,phone,address",
        purchaseOnly: "1",
        usesLogistics: "1",
      },
    },
    // daily and dated are both omitted: a hireable item can be daily or
    // standard and any dated state, so listing_type stays visible on the
    // form.
    { logistics: true, purchaseable: true, subscribed: false },
  ),
  listingTemplateEntry(
    "physical-product",
    {
      collectsImages: true,
      copyContext: "item",
      guideSlug: "create-a-physical-product",
      icon: "package",
      location: false,
      pickerOrder: 1,
      requires: null,
      seed: purchaseSeed("email,address"),
    },
    PURCHASABLE,
  ),
  listingTemplateEntry(
    "donation",
    {
      copyContext: "donation",
      guideSlug: "create-a-donation",
      icon: "heart",
      location: false,
      pickerOrder: 8,
      requires: null,
      seed: { ...purchaseSeed("email"), canPayMore: "1" },
    },
    PURCHASABLE,
  ),
  listingTemplateEntry(
    "subscription",
    {
      copyContext: "subscription",
      guideSlug: "create-a-subscription",
      icon: "repeat",
      location: false,
      pickerOrder: 7,
      requires: "subscriptions",
      seed: {
        fields: "email",
        listingType: "standard",
        purchaseOnly: "",
        recurringInterval: "month",
        usesLogistics: "",
      },
    },
    // A subscription can also be posted, or need no check-in, so only the
    // undated standard shape is pinned.
    { daily: false, dated: false, subscribed: true },
  ),
];
/* jscpd:ignore-end */

/** Look up a named listing template by raw id, or null for absent, "custom",
 *  or unknown values (including prototype keys like "toString"). */
export const listingTemplateOrNull = (
  templateId: string | null | undefined,
): ListingTemplate | null =>
  templateId
    ? (LISTING_TEMPLATES.find((template) => template.id === templateId) ?? null)
    : null;

/** Look up a declared listing template by its typed id. */
export const listingTemplate = (id: TemplateId): ListingTemplate =>
  requireValue(
    listingTemplateOrNull(id),
    `No listing template is declared as "${id}"`,
  );

/** The form vocabulary for a template. An unknown or absent template uses the
 *  neutral item vocabulary, which also covers the Custom form. */
export const listingCopyContext = (
  templateId: string | null | undefined,
): ListingCopyContext =>
  listingTemplateOrNull(templateId)?.copyContext ?? "item";

export type DimensionSource = Pick<
  Listing,
  "date" | "listingType" | "purchaseOnly" | "recurringPrice" | "usesLogistics"
>;

export const dimensionsOf = (source: DimensionSource): Dimensions => ({
  daily: source.listingType === "daily",
  dated: source.date !== "",
  logistics: source.usesLogistics,
  purchaseable: source.purchaseOnly,
  subscribed: source.recurringPrice > 0,
});

/** True when the signature pins this dimension to the other value. */
const pinnedOther = (pinned: boolean | undefined, actual: boolean): boolean =>
  pinned !== undefined && pinned !== actual;

const matchesSignature = (
  signature: TemplateSignature,
  dims: Dimensions,
): boolean =>
  !pinnedOther(signature.daily, dims.daily) &&
  // dated is only meaningful when daily is explicitly pinned to false.
  !(signature.daily === false && pinnedOther(signature.dated, dims.dated)) &&
  !pinnedOther(signature.purchaseable, dims.purchaseable) &&
  !pinnedOther(signature.logistics, dims.logistics) &&
  signature.subscribed === dims.subscribed;

export const inferTemplate = (
  source: DimensionSource,
): ListingTemplate | null =>
  LISTING_TEMPLATES.find((tmpl) =>
    matchesSignature(tmpl.signature, dimensionsOf(source)),
  ) ?? null;

/** The new-listing forms that collect pictures before the listing exists.
 *  The custom form shows every option, so it collects pictures too. */
export const newListingCollectsImages = (
  templateId: string | null | undefined,
): boolean =>
  templateId === "custom" ||
  (listingTemplateOrNull(templateId)?.collectsImages ?? false);

/**
 * Both halves of the condition are needed. The template choice alone rejects
 * the Custom card's legitimate unnamed shape. The submitted dimensions alone
 * are vacuous, because a blank date never infers one-off.
 *
 * Together they distinguish "forgot the date" from "different type".
 */
export const submissionRequiresDate = (
  chosenTemplateId: string | null,
  submittedDimensions: Dimensions,
): boolean =>
  chosenTemplateId === "one-off-event" &&
  !submittedDimensions.daily &&
  !submittedDimensions.purchaseable &&
  !submittedDimensions.subscribed &&
  !submittedDimensions.logistics;
