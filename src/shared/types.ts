// effects: pure
/** Types for the ticket reservation system. */

import * as v from "valibot";
import type {
  BlindIndex,
  EnvKeyEncrypted,
  OwnerKeyEncrypted,
  PasswordHash,
  TokenHash,
  WrappedKey,
} from "#crypto/sealed.ts";
import type { DecodedRowOf } from "#db/select/tables.ts";
import { mapNotNullish } from "#fp";
import { bindFirst } from "#shared/fp-bind.ts";
import type { SettingChoice } from "#shared/settings/values.ts";
import { guardFor } from "#shared/validation/guard.ts";
import { clampInteger, integerAtLeast } from "#shared/validation/number.ts";

/** Type guard: a non-null, non-array object (a Record shape). */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One labeled link shown in admin navigation or setup banners. */
export type LabeledLink = {
  label: string;
  href: string;
};

export const SuperuserChoiceSchema = v.picklist([
  "",
  "self-managed",
  "enabled",
]);
export type SuperuserChoice = v.InferOutput<typeof SuperuserChoiceSchema>;
export const isSuperuserChoice = guardFor(SuperuserChoiceSchema);

/** Schema for an individual contact field name. */
export const ContactFieldSchema = v.picklist([
  "email",
  "phone",
  "address",
  "special_instructions",
]);
export type ContactField = v.InferOutput<typeof ContactFieldSchema>;
export const CONTACT_FIELDS = ContactFieldSchema.options;
export const isContactField = guardFor(ContactFieldSchema);

declare const listingFieldsBrand: unique symbol;

/** Comma-separated ContactField names, or empty for name only. */
export type ListingFields = string & {
  readonly [listingFieldsBrand]: "ListingFields";
};

/** Attendee contact details: name plus each optional contact field. */
export type ContactInfo = Record<"name" | ContactField, string>;

/** Required name and email with optional contact fields. */
export type ContactFields = Pick<ContactInfo, "name" | "email"> &
  Partial<Omit<ContactInfo, "name" | "email">>;

export type Theme = SettingChoice<"theme">;

/* jscpd:ignore-start -- standard valibot picklists and type guards */
/** Supported payment provider identifiers. */
export const PaymentProviderSchema = v.picklist(["stripe", "square", "sumup"]);
export type PaymentProviderType = v.InferOutput<typeof PaymentProviderSchema>;
export const isPaymentProvider = guardFor(PaymentProviderSchema);

/** Persisted payment-provider setting: provider id, "none", or unset. */
export const PaymentProviderSettingSchema = v.picklist([
  ...PaymentProviderSchema.options,
  "none",
]);
export type PaymentProviderSetting = v.InferOutput<
  typeof PaymentProviderSettingSchema
>;
export const isPaymentProviderSetting = guardFor(PaymentProviderSettingSchema);
/* jscpd:ignore-end */

/** Listing type: standard (one-time) or daily (date-based booking). */
export const ListingTypeSchema = v.picklist(["standard", "daily"]);
export type ListingType = v.InferOutput<typeof ListingTypeSchema>;
export const isListingType = guardFor(ListingTypeSchema);

/** Persisted email template discriminator. */
export type EmailTemplateType = "confirmation" | "admin";

/** Part of an email template: subject, html body, or plain text. */
export type EmailTemplateFormat = "subject" | "html" | "text";

/** True when a listing has a non-zero price or accepts pay-what-you-want. */
export const isPaidListing = (
  listing: Pick<
    Listing,
    "unitPrice" | "canPayMore" | "customisableDays" | "dayPrices"
  >,
): boolean =>
  listing.unitPrice > 0 ||
  listing.canPayMore ||
  (listing.customisableDays &&
    Object.values(listing.dayPrices).some((price) => price > 0));

/** True for a real ticket row (quantity >= 1), false for a quantity-0 sentinel. */
export const hasTicketQuantity = (row: { quantity: number }): boolean =>
  row.quantity > 0;

/** Upper bound on multi-day booking duration (bounds per-day capacity SQL). */
export const MAX_DURATION_DAYS = 90;
/**
 * Booking durations clamp valid whole numbers to one safe-integer range.
 * Fractions, non-finite numbers, and unsafe integers are rejected.
 */
const clampBookingDuration = clampInteger(1, MAX_DURATION_DAYS);

/** Clamp a valid whole-day count to the supported booking range. */
export const clampDurationDays = (value: number): number => {
  try {
    return clampBookingDuration(value);
  } catch (error) {
    throw new Error(`Invalid booking duration: ${String(value)}`, {
      cause: error,
    });
  }
};

/** Minor-unit prices keyed by booked day count for customisable-days listings. */
export type DayPrices = Record<number, number>;

/** Package members also accept leading zeroes. All price maps use the same
 * bookable range and whole minor-unit amounts. */
export const dayPricesRecord = (
  keys: "canonical" | "padded",
  message?: v.ErrorMessage<v.BaseIssue<unknown>>,
  dayMessage = message,
  priceMessage = message,
): v.GenericSchema<Record<string, unknown>, Record<string, number>> => {
  const day = v.pipe(
    v.string(),
    v.regex(
      keys === "padded" ? /^0*[1-9]\d*$/ : /^[1-9]\d*$/,
      dayMessage ?? "day count must be a positive whole number",
    ),
    v.check(
      (key) => Number(key) <= MAX_DURATION_DAYS,
      dayMessage ?? `day count must be between 1 and ${MAX_DURATION_DAYS}`,
    ),
  );
  return v.record(day, integerAtLeast(0, priceMessage), message);
};

/** Canonical day counts and minor-unit prices in JSON. */
export const JsonDayPricesSchema: v.GenericSchema<
  Record<string, unknown>,
  Record<string, number>
> = dayPricesRecord("canonical");

/** Strict stored shape for per-day-count prices. */
export const DayPricesSchema: v.GenericSchema<
  Record<string, unknown>,
  DayPrices
> = v.pipe(
  v.intersect([
    v.custom<Record<string, unknown>>(isRecord),
    JsonDayPricesSchema,
  ]),
  v.transform((prices): DayPrices => prices),
);

/** Coerce a stored or parsed value into valid DayPrices (invalid entries drop). */
export const parseDayPrices = (raw: unknown): DayPrices => {
  if (typeof raw !== "object" || raw === null) return {};
  return Object.fromEntries(
    mapNotNullish(
      ([key, value]: [string, unknown]): [number, number] | null => {
        const days = Number(key);
        const price = Number(value);
        return Number.isInteger(days) &&
          days >= 1 &&
          days <= MAX_DURATION_DAYS &&
          Number.isSafeInteger(price) &&
          price >= 0
          ? [days, price]
          : null;
      },
    )(Object.entries(raw)),
  );
};

/** The subset of listing fields needed to reason about day-count pricing. */
export type DayPricedListing = Pick<
  Listing,
  "customisableDays" | "dayPrices" | "durationDays"
>;

export const ascending = (a: number, b: number): number => a - b;

/** Offered day counts for a customisable listing, ascending, within durationDays. */
export const availableDayCounts = (listing: DayPricedListing): number[] => {
  if (!listing.customisableDays) return [];
  const max = clampDurationDays(listing.durationDays);
  const valid = Object.keys(listing.dayPrices)
    .map(Number)
    .filter((n) => n >= 1 && n <= max);
  return valid.toSorted(ascending);
};

/** Minor-unit price for `days` on a customisable listing, or null when unoffered. */
export const dayPriceFor = (
  listing: DayPricedListing,
  days: number,
): number | null => {
  if (!listing.customisableDays) return null;
  const max = clampDurationDays(listing.durationDays);
  if (!Number.isInteger(days) || days < 1 || days > max) return null;
  return listing.dayPrices[days] ?? null;
};

export type ItemImageColumns = {
  imageUrl: string;
  imageThumbUrl: string;
  imageAltText: string;
};

/** Stored listing row with projected first image and per-day prices. */
export type Listing = Omit<DecodedRowOf<"listings">, "bookedQuantity"> &
  ItemImageColumns & { dayPrices: DayPrices };

export type Image = DecodedRowOf<"images">;
export type LogisticsAgent = DecodedRowOf<"logistics_agents">;
export interface Attendee extends ContactInfo {
  /** @unread-fields dynamic-read: The tickets page, token views, and merge
   * tables read this field off the structurally identical ListingAttendeeRow. */
  attachment_downloads: number;
  /** Admitted tickets, 0..quantity. A quantity 0 ghost line stores 0. */
  checked_in: number;
  created: string;
  date: string | null;
  email_owed?: number;
  email_pending?: number;
  /** Exclusive end YYYY-MM-DD of the booked range, or null when date-less. */
  end_date: string | null;
  id: number;
  kind: string;
  /** Pinned latitude for the address, or empty when unset. */
  lat: string;
  listing_id: number;
  /** Pinned longitude for the address, or empty when unset. */
  lng: string;
  /** The package group of this row (0 = none) and its parent listing (0 = none). */
  package_group_id: number;
  parent_listing_id: number;
  payment_id: string;
  /** Owner-key-encrypted PII blob, or empty on a just-created echo. */
  pii_blob: OwnerKeyEncrypted | "";
  price_paid: string;
  quantity: number;
  refunded: boolean;
  /** Remaining balance owed in minor units (0 when fully paid). */
  remaining_balance: number;
  /** Whether each delivered listing books separate drop-off/collection agents. */
  split_logistics_agents: boolean;
  /** Owner-defined status id, or null for default. */
  status_id: number | null;
  ticket_token: string;
  ticket_token_index: BlindIndex;
  /** Registration webhooks still owed. */
  webhooks_pending: number;
}

export type Session = Omit<
  DecodedRowOf<"sessions">,
  "token" | "userId" | "wrappedDataKey"
> & {
  token: TokenHash; // Contains the hashed token for DB storage
  userId: number;
  wrappedDataKey: WrappedKey | null;
};

/** Admin role levels: owner, manager, delivery agent, content editor, door scanner. */
export const AdminLevelSchema = v.picklist([
  "owner",
  "manager",
  "agent",
  "editor",
  "scanner",
]);

export const STAFF_ADMIN_LEVELS = ["owner", "manager"] as const;
const OWNER_ADMIN_LEVELS = ["owner"] as const;
export const CONTENT_ADMIN_LEVELS = ["owner", "manager", "editor"] as const;
export const SITE_ADMIN_LEVELS = ["owner", "editor"] as const;
export const DELIVERY_ADMIN_LEVELS = ["owner", "manager", "agent"] as const;
export const DOOR_ADMIN_LEVELS = ["owner", "manager", "scanner"] as const;
export const ALL_ADMIN_LEVELS =
  AdminLevelSchema.options as readonly AdminLevel[];
export type AdminLevel = v.InferOutput<typeof AdminLevelSchema>;

const hasRole = (levels: readonly AdminLevel[], level: AdminLevel): boolean =>
  levels.includes(level);
const roleIn = bindFirst(hasRole);

/* jscpd:ignore-start -- declarative role predicate exports */
export const isStaffRole = roleIn(STAFF_ADMIN_LEVELS);
export const isOwnerRole = roleIn(OWNER_ADMIN_LEVELS);
export const isDeliveryRole = roleIn(DELIVERY_ADMIN_LEVELS);
export const isDoorRole = roleIn(DOOR_ADMIN_LEVELS);
export const isContentRole = roleIn(CONTENT_ADMIN_LEVELS);
export const isSiteRole = roleIn(SITE_ADMIN_LEVELS);
/* jscpd:ignore-end */
export const isAdminLevel = guardFor(AdminLevelSchema);

/** Session data needed by admin page templates */
export type AdminSession = {
  readonly adminLevel: AdminLevel;
  readonly settingsNagItems?: readonly LabeledLink[];
};

/** A stored user. `adminLevel` holds an encrypted "owner", "manager",
 * "agent", "editor" or "scanner". `kekVersion` names the KEK scheme for
 * `wrappedDataKey`: 1 = legacy (hash-derived), 2 = password-bound. */
export type User = Omit<
  DecodedRowOf<"users">,
  | "inviteCodeHash"
  | "inviteExpiry"
  | "inviteWrappedDataKey"
  | "passwordHash"
  | "usernameIndex"
  | "wrappedDataKey"
> & {
  // Encrypted SHA-256 of the invite token, null once the password is set.
  inviteCodeHash: EnvKeyEncrypted | null;
  inviteExpiry: EnvKeyEncrypted | null; // encrypted ISO 8601, null after password set
  // DATA_KEY wrapped under the invite code, set at invite time so the user can
  // self-activate at /join. Null once activated (see users.acceptInvite).
  inviteWrappedDataKey: WrappedKey | null;
  // PBKDF2 hash encrypted at rest. "" for an invited user yet to set one.
  passwordHash: EnvKeyEncrypted<PasswordHash> | "";
  usernameIndex: BlindIndex; // HMAC hash for lookups
  wrappedDataKey: WrappedKey | null; // wrapped with user's KEK
};

/** A stored group. */
export type Group = DecodedRowOf<"groups">;

/** One public catalog category, sealed text decoded. */
export type Category = DecodedRowOf<"categories">;

/** A group paired with the active member listings used to decide and render it. */
export interface GroupWithMembers {
  group: Group;
  members: ListingWithCount[];
}

/** Listing membership in a group, with optional package price override. */
export type GroupListing = DecodedRowOf<"group_listings"> & {
  packagePrice: number | null;
};

export type ImageUse = DecodedRowOf<"image_uses">;

export const SitePageItemTypeSchema = v.picklist(["listing", "group", "page"]);
export type SitePageItemType = v.InferOutput<typeof SitePageItemTypeSchema>;
export const isSitePageItemType = guardFor(SitePageItemTypeSchema);

/** User-created content page ordered by sortOrder with encrypted text columns. */
export type SitePage = DecodedRowOf<"site_pages">;

/** Narrow site-page projection for public navigation (skips encrypted content). */
export type SitePageNavRow = Pick<
  SitePage,
  "hidden" | "id" | "name" | "slug" | "sortOrder"
>;

/** Ordered membership edge linking an item into a site page. */
export type SitePageItem = Omit<DecodedRowOf<"site_page_items">, "itemType"> & {
  itemType: SitePageItemType;
};

/** Public news post with plaintext created date and encrypted text columns. */
export type NewsPost = DecodedRowOf<"news_posts">;

/** Narrow news projection for RSS feeds and admin lists. */
export type NewsPostSummary = Pick<
  NewsPost,
  "id" | "created" | "slug" | "name" | "snippet"
>;

/** Public news list card projection: summary plus first image. */
export type NewsPostCard = NewsPostSummary & ItemImageColumns;

/** Price modifier row plus projected net ledger revenue in minor units. */
export type Modifier = DecodedRowOf<"modifiers"> & { totalRevenue: number };

/** Listing columns needed to sort listings in display order. */
export type SortableListing = Pick<
  Listing,
  | "bookableDays"
  | "customisableDays"
  | "date"
  | "durationDays"
  | "id"
  | "listingType"
  | "maximumDaysAfter"
  | "minimumDaysBefore"
  | "name"
>;

export type ListingWithCount = Listing & {
  attendeeCount: number;
  /** Projected servicing costs posted against this listing, in minor units. */
  cost: number;
  /** Projected recognised income over this listing's ledger rows, in minor units. */
  income: number;
  /** Projected recognised income minus servicing cost, in minor units. */
  profit: number;
  /** Trigger-maintained COUNT of this listing's booking rows. */
  ticketsCount: number;
};

/** Admin listing shape without internal blind-index columns. */
export type AdminListing = Omit<ListingWithCount, "slugIndex">;

/** A record that an operator knows by its name. */
export type NamedRecord = {
  id: number;
  name: string;
};

/** A linkable record with its active flag (deactivated records render muted). */
export type LinkableItem = NamedRecord & { active: boolean };

/** Attendee fields read by the shared attendee table and column registry. */
export type DisplayAttendee = Pick<
  Attendee,
  | "address"
  | "checked_in"
  | "created"
  | "date"
  | "email"
  | "email_owed"
  | "email_pending"
  | "id"
  | "kind"
  | "listing_id"
  | "name"
  | "phone"
  | "quantity"
  | "refunded"
  | "special_instructions"
  | "ticket_token"
  | "webhooks_pending"
>;
