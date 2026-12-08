// effects: pure
/**
 * Types for attendee operations
 */

import type { BlindIndex, OwnerKeyEncrypted } from "#crypto/sealed.ts";
import type { AttendeeKind } from "#db/attendees/kind.ts";
import type { BookingSource } from "#db/contact-tokens.ts";
import type { AttendeeCreationFailureReason } from "#shared/attendee-failures.ts";
import type { PendingNotificationFlag } from "#shared/attendees/notification-flags.ts";
import type {
  RecurringIntervalChoice,
  SubscriptionPlan,
  SubscriptionStatus,
} from "#shared/subscriptions/plan.ts";
import type { Attendee, ContactFields, ContactInfo } from "#types";

/** Per-(child, parent) unit allocation from the booking fold: the quantity of
 * `childId` chosen under `parentId` in one order. An order where the same child
 * appears under two parents has two entries (distinct parentIds). The summed
 * `qty` over all entries for one child equals that child's `quantities` map
 * value.
 * Used by `expandChildAllocations` to produce one `listing_attendees` row per
 * entry instead of one summed row. */
export type ChildAllocation = {
  childId: number;
  parentId: number;
  qty: number;
};

/** Aggregated statistics for active listings */
export type ActiveListingStats = {
  income: number;
  tickets: number;
  attendees: number;
};

/** Encrypted attendee data for insertion */
export type EncryptedAttendeeData = {
  created: string;
  ticketToken: string;
  ticketTokenIndex: BlindIndex;
  encryptedPiiBlob: OwnerKeyEncrypted;
  /** NULL is unqualified history; empty proves the PII has no payment id. */
  piiPaymentSessionId: string | null;
};

/** Input for encrypting attendee fields */
export type EncryptInput = ContactInfo & {
  paymentId: string;
  /** Business time the booking happened. Defaults to the create-time clock. */
  created?: string;
};

/** Input for building an Attendee result from an insert */
export type BuildAttendeeInput = ContactInfo & {
  insertId: number | bigint | undefined;
  listingId: number;
  created: string;
  /** The confirmation-email flag the create batch wrote for this row. */
  emailPending?: PendingNotificationFlag | undefined;
  webhooksPending?: PendingNotificationFlag | undefined;
  kind: string;
  paymentId: string;
  quantity: number;
  pricePaid: number;
  ticketToken: string;
  ticketTokenIndex: BlindIndex;
  date: string | null;
  durationDays?: number;
  remainingBalance: number;
  statusId: number | null;
  /** Package group this booking row belongs to (0 = not a package). */
  packageGroupId: number;
  parentListingId: number;
};

/** Result of atomic attendee creation. A failure carries the listings whose
 * lines did not fit when the refusal was checked — empty when the failure was
 * not one listing's capacity shortfall (a duplicate slot, a replayed ledger
 * event, or a race that freed the room again before the check). */
export type CreateAttendeeResult =
  | { success: true; attendees: Attendee[] }
  | {
      success: false;
      reason: AttendeeCreationFailureReason;
      listingIds: number[];
    };

/** A single listing booking within a multi-listing attendee creation */
export type ListingBooking = {
  listingId: number;
  quantity?: number;
  pricePaid?: number;
  date?: string | null;
  /** Days booked, defaulting to 1. Means nothing unless `date` is set. */
  durationDays?: number;
  /** Shared per-order token written on every row of one checkout (defaults to
   * "" — legacy/parent-less bookings). Set once per create, not per caller. */
  orderToken?: string;
  /** The parent listing this row was folded under when it is a chosen child
   * (defaults to 0 — not a folded child). */
  parentListingId?: number;
  /** The package this row was booked through (defaults to 0 — not part of any
   * package). Stamped per row by the caller (`stampBookingPackages`) — an order
   * can carry several packages — so tickets/emails group each line under the
   * right bundle by this id. */
  packageGroupId?: number | undefined;
  /** The plan of the subscription this row bought. Absent for an ordinary
   *  ticket. */
  subscription?: SubscriptionPlan | undefined;
};

/** A concrete booking line — every field resolved (unlike the optional-field
 * `ListingBooking` cart input). Used by capacity checks and the booking builder. */
export type LineBooking = {
  listingId: number;
  quantity: number;
  date: string | null;
  durationDays: number;
};

/** Input for creating an attendee atomically (one or more listings) */
export type AttendeeInput = ContactFields & {
  /** Discriminator for attendee-like rows. Defaults to the customer attendee kind. */
  kind?: AttendeeKind;
  paymentId?: string;
  bookings: ListingBooking[];
  /** The caller already resolved parents against these exact bookings. */
  orderParentsAnnotated?: true;
  parentIdsByChild?: ReadonlyMap<number, readonly number[]>;
  /** Order-level remaining balance in minor units (plaintext). Defaults to 0. */
  remainingBalance?: number;
  /** Owner-defined status id assigned to the new attendee. */
  statusId?: number | null;
  /** When true the per-booking capacity guard is dropped so the bookings are
   * inserted unconditionally. Admin manual add only — public/webhook callers
   * leave it false so capacity is always enforced. */
  allowOverbook?: boolean;
  /** Booking origin, used to split the per-contact booking count between online
   * checkouts and admin manual adds. Defaults to "public" so a newly added
   * checkout path can never be silently left uncounted; the admin manual-add
   * paths pass "admin" explicitly. */
  source?: BookingSource;
  /** Whether the confirmation email is owed from birth, and who the booking
   * came from: 0 none, 1 booked online, 2 added by an admin. Defaults to 0.
   * The paid path sets 1 when a booked listing collects an email; the admin
   * add paths set 2 under the same condition. */
  emailPending?: PendingNotificationFlag;
  /** Whether the registration webhooks are owed from birth, with the same
   * values as `emailPending`. Only the paid path sets this (1), when a booked
   * listing has a webhook URL. Defaults to 0. */
  webhooksPending?: PendingNotificationFlag;
  /** Stable token used to make a retried create identify the same attendee. */
  ticketToken?: string;
  /** Business time the booking happened, when the caller stamps a historical
   * one. Defaults to the create-time clock. */
  created?: string;
};

/** The columns that keep the Stripe subscription plan of a booking row. A
 *  write that copies a row copies them all, or the plan is lost. */
export const SUBSCRIPTION_PLAN_COLUMNS = [
  "recurring_interval",
  "recurring_price",
  "recurring_tax",
  "subscription_id",
  "subscription_status",
] as const;

/**
 * Row from listing_attendees — per-listing booking data
 *
 * @unread-fields dynamic-read: copiedBookingColumns picks each stored column
 *   by COPIED_COLUMNS name for merge inserts.
 */
export type ListingAttendeeRow = {
  listing_id: number;
  start_at: string | null;
  end_at: string | null;
  quantity: number;
  checked_in: number;
  refunded: number;
  price_paid: number;
  ledger_event_group: string;
  attachment_downloads: number;
  /** Per-order token shared by every row created in one checkout; "" for legacy
   * rows and parent-less bookings. */
  order_token: string;
  /** Parent listing this row was folded under (a chosen child); 0 otherwise. */
  parent_listing_id: number;
  /** The package group this order belongs to; 0 when not a package order. */
  package_group_id: number;
  /** The Stripe subscription plan of the row. Blank and zero when the row
   *  started no subscription. */
  recurring_interval: RecurringIntervalChoice;
  recurring_price: number;
  recurring_tax: number;
  subscription_id: string;
  subscription_status: SubscriptionStatus | "";
};

/** A booking row of the token reads: the shared booking fields plus the
 * read-resolved email rule, asked about the row's own listing
 * (`emailOwedColumn`). The CASE keeps it 0 while the attendee's flag is
 * down, so the entry's view needs no second rule beside the SQL one. */
export type TokenBookingRow = ListingAttendeeRow & { email_owed: number };

/** An attendee with all their listing bookings (for token resolution) */
export type AttendeeWithBookings = {
  /** Base attendee fields (PII, token, created — shared across listings) */
  id: number;
  created: string;
  kind: string;
  ticket_token: string;
  ticket_token_index: BlindIndex;
  pii_blob: OwnerKeyEncrypted;
  /** Order-level remaining balance in minor units (plaintext). */
  remaining_balance: number;
  /** Owner-defined status id (plaintext); null for legacy/default. */
  status_id: number | null;
  /** The registration webhooks still owed, so a failed send stays visible. */
  webhooks_pending: number;
  /** 1 while a booked listing still collects an email (`emailOwedSql`). */
  email_owed: number;
  /** 0 none, 1 online booking, 2 admin add — an owed confirmation email. */
  email_pending: number;
  /** Per-listing bookings, sorted by start_at then listing_id */
  bookings: TokenBookingRow[];
};

/** Item for batch availability check */
export type BatchAvailabilityItem = {
  listingId: number;
  quantity: number;
  /** Duration in days for multi-day bookings (defaults to 1 when absent). */
  durationDays?: number;
};

/** Contact PII plus the decrypted identifiers needed to rebuild a PII blob:
 * the {@link ContactInfo} fields alongside the attendee's `payment_id` and
 * `ticket_token`. The single shape used to (re)build an encrypted PII blob. */
export type AttendeePii = ContactInfo & {
  /** Decrypted payment_id for PII blob rebuild (from existing attendee) */
  payment_id: string;
  /** Decrypted ticket_token for PII blob rebuild (from existing attendee) */
  ticket_token: string;
  /** Latitude pinned by an operator ("" = not pinned; never set at booking) */
  lat: string;
  /** Longitude pinned by an operator ("" = not pinned; never set at booking) */
  lng: string;
};

/**
 * A desired final-state listing line for the atomic attendee edit path.
 * One per listing registration the operator wants the attendee to end up with.
 * Shared by the admin form model (which builds it) and the DB edit helper
 * (which applies it) so the shape is defined once.
 */
export type DesiredListingLine = {
  /** Stable identity of the existing row
   * (`${listingId}|${startAt}|${parentListingId}|${packageGroupId}`). Empty
   * string for newly-added lines. */
  key: string;
  listingId: number;
  quantity: number;
  /** YYYY-MM-DD for daily listings, null otherwise. */
  date: string | null;
  /** Duration (days) — only meaningful for daily listings. Defaults to 1. */
  durationDays: number;
  /** True when the line carries an existing listing_attendees identity. */
  exists: boolean;
  /** The package path this row belongs to (0/absent = none) — part of the
   * row's slot identity, so an edit targets the right row when the same
   * listing was booked through two packages. */
  packageGroupId?: number;
  /** The parent this row was folded under as an add-on (0/absent = none) —
   * the last slot-identity dimension, so a child booked under a parent and
   * the same listing's own standalone row never read as one duplicate slot.
   * Only an EXISTING row carries a parent; the admin form never creates
   * folded-child rows. */
  parentListingId?: number;
};

/** The fields that name one booking line of an attendee. */
export type BookingLine = Pick<
  Attendee,
  "date" | "listing_id" | "package_group_id" | "parent_listing_id" | "quantity"
>;
