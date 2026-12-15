// effects: pure
/** Attendee, booking, payment, and activity tables. */

import { ATTENDEE_KIND, SERVICING_KIND } from "#db/attendees/kind.ts";
import { sql, sqlLiteral } from "#db/sql.ts";
import {
  attendeeIdColumn,
  datedRowColumns,
  recurringOfferColumns,
  sortOrderColumn,
  statefulColumns,
} from "./columns.ts";
import {
  checked,
  defaulted,
  requiredTextKey,
  rowId,
  text,
  textKey,
  textOrNull,
  textStartingAtNull,
  textStartingBlank,
  wholeNumber,
  wholeNumberOrNull,
  wholeNumberStartingAtNull,
  wholeNumberStartingAtOne,
  wholeNumberStartingAtZero,
} from "./scalar-columns.ts";
import {
  type Column,
  declaredTables,
  plainIndex,
  uniqueIndex,
} from "./types.ts";

/** The plan Stripe reported at subscription time, with the VAT inside each
 * payment. A later listing edit never changes it. */
const subscriptionPlanColumns = [
  ...recurringOfferColumns,
  ["recurring_tax", wholeNumberStartingAtZero],
  ["subscription_id", textStartingBlank],
  ["subscription_status", textStartingBlank],
] as const satisfies readonly Column[];

/* jscpd:ignore-start -- static table schema data, not code */
export const attendeeTables = declaredTables([
  [
    "attendee_statuses",
    {
      columns: [
        ["id", rowId],
        sortOrderColumn,
        ["name", text],
        ["is_public_default", wholeNumberStartingAtZero],
        ["is_paid_default", wholeNumberStartingAtZero],
        ["is_reservation", wholeNumberStartingAtZero],
        ["reservation_amount", defaulted(text, "0")],
      ],
      indexes: [plainIndex("idx_attendee_statuses_sort_order", "sort_order")],
    },
  ],

  [
    "attendees",
    {
      columns: [
        ...datedRowColumns,
        [
          "kind",
          checked(
            sql`kind IN (${sqlLiteral(ATTENDEE_KIND)}, ${sqlLiteral(SERVICING_KIND)})`,
          )(defaulted(text, ATTENDEE_KIND)),
        ],
        ["checked_in", textStartingBlank],
        ["ticket_token_index", textOrNull],
        ["pii_blob", textStartingBlank],
        // NULL means unqualified history and remains unavailable to bulk
        // refunds. Empty proves PII has no payment id. Otherwise this names
        // the canonical payment row that proves the PII payment id.
        ["pii_payment_session_id", textOrNull],
        ["status_id", wholeNumberStartingAtNull],
        ["split_logistics_agents", wholeNumberStartingAtZero],
        // Whether a notification send is owed for this booking, and who the
        // booking came from: 0 none, 1 booked online, 2 added by an admin.
        // An owed send that never got through keeps the flag up, so the
        // admin sees it.
        ["email_pending", wholeNumberStartingAtZero],
        ["webhooks_pending", wholeNumberStartingAtZero],
        // HMAC blind-index of the attendee's phone. The index is filled
        // lazily the first time an admin texts them, so inbound SMS replies
        // can be matched back to the attendee. The number is never stored
        // in the clear.
        ["phone_index", textStartingBlank],
        // Optional YYYY-MM-DD date for servicing events that hold no listings.
        // Linked servicing events derive their date from listing_attendees.start_at.
        ["service_date", textStartingAtNull],
      ],
      indexes: [
        plainIndex("idx_attendees_kind", "kind"),
        {
          columns: ["kind"],
          name: "idx_attendees_pending_flags",
          where: sql`email_pending > 0 OR webhooks_pending > 0`,
        },
        uniqueIndex("idx_attendees_ticket_token_index", "ticket_token_index"),
        plainIndex("idx_attendees_status_id", "status_id"),
        plainIndex("idx_attendees_phone_index", "phone_index"),
      ],
    },
  ],

  [
    "listing_attendees",
    {
      columns: [
        ["id", rowId],
        ["listing_id", wholeNumber],
        attendeeIdColumn,
        ["start_at", textStartingAtNull],
        ["end_at", textStartingAtNull],
        ["quantity", wholeNumberStartingAtOne],
        // How many of this row's quantity the doors admitted: 0..quantity. A
        // quantity 0 ghost row always stores 0, and the admit write caps at
        // quantity so concurrent doors cannot pass it.
        ["checked_in", wholeNumberStartingAtZero],
        // Ledger event group of the booking order for this row. Per-row money
        // projections find this booking's legs even across multiple orders for
        // one listing. Set on booking creation and backfill. Empty when no legs
        // exist.
        ["ledger_event_group", textStartingBlank],
        ["attachment_downloads", wholeNumberStartingAtZero],
        ["start_agent_id", wholeNumberStartingAtNull],
        ["end_agent_id", wholeNumberStartingAtNull],
        ["start_time", textStartingBlank],
        ["end_time", textStartingBlank],
        ["start_done", wholeNumberStartingAtZero],
        ["end_done", wholeNumberStartingAtZero],
        // Per-booking token shared by all attendee rows in one checkout (parent
        // and chosen children) for admin grouping. Empty for legacy rows and
        // parentless bookings.
        ["order_token", textStartingBlank],
        // For a folded child row, the parent listing the buyer chose it under
        // (0 = not a folded child). A child summed across two parents records the
        // first — the common case is one parent → one child.
        ["parent_listing_id", wholeNumberStartingAtZero],
        // Package group id for this order (0 = not a package), stamped on every
        // row in a package checkout. Tickets and emails group lines by this id.
        // Standalone orders of the same listings are not mistaken for a package.
        ["package_group_id", wholeNumberStartingAtZero],
        ...subscriptionPlanColumns,
      ],
      // FKs omitted — libsql's FK enforcement causes issues during table
      // recreation migrations. Referential integrity is enforced by application
      // logic and the indexes below.
      indexes: [
        {
          // Includes parent_listing_id so the same child under two parents gets
          // two distinct rows instead of colliding. Includes package_group_id so
          // overlapping packages or standalone rows keep one row per path. Plain
          // lines store 0 for both, so their slot stays unchanged.
          columns: [
            "listing_id",
            "attendee_id",
            "start_at",
            "parent_listing_id",
            "package_group_id",
          ],
          name: "idx_listing_attendees_listing_attendee_start",
          unique: true,
        },
        plainIndex(
          "idx_listing_attendees_attendee_listing",
          "attendee_id",
          "listing_id",
        ),
        // Overlap queries filter `start_at < dayEnd AND end_at > dayStart`
        // with future bounds. Putting end_at first skips historical rows in
        // the index range scan. Per-day capacity SUMs stay O(active rows).
        plainIndex(
          "idx_listing_attendees_listing_end_start",
          "listing_id",
          "end_at",
          "start_at",
        ),
        // The Logistics tab's Other Attendees list overlaps a date window
        // across ALL listings, so the listing_id-first index cannot serve it.
        // Same end_at-first shape skips historical rows instead of scanning
        // every booking.
        plainIndex("idx_listing_attendees_end_start", "end_at", "start_at"),
        // The ledger-replay owner lookup seeks bookings by ledger_event_group.
        // Without this index it scans every row ever booked. Blank default rows
        // collapse to one key, so real groups seek directly.
        plainIndex(
          "idx_listing_attendees_ledger_event_group",
          "ledger_event_group",
        ),
        // A subscription delivery seeks its row by status and Stripe id, and
        // the scheduled check walks the live statuses. Rows with no
        // subscription share the blank status key, so neither read visits
        // them.
        plainIndex(
          "idx_listing_attendees_subscription",
          "subscription_status",
          "subscription_id",
        ),
        {
          columns: ["id"],
          name: "idx_listing_attendees_subscribed_id",
          where: sql`subscription_id != ''`,
        },
      ],
    },
  ],

  [
    "checkout_stages",
    {
      columns: [
        ["payment_session_id", requiredTextKey],
        attendeeIdColumn,
        ["provider", text],
        ["ticket_tokens", text],
        ...statefulColumns,
      ],
      indexes: [
        uniqueIndex("idx_checkout_stages_attendee_id", "attendee_id"),
        plainIndex(
          "idx_checkout_stages_state_created_at",
          "state",
          "created_at",
        ),
      ],
    },
  ],

  [
    "processed_payments",
    {
      columns: [
        ["payment_session_id", textKey],
        ["attendee_id", wholeNumberOrNull],
        ["processed_at", text],
        ["ticket_tokens", textStartingBlank],
        ["failure_data", textStartingBlank],
        ["payment_reference", textStartingBlank],
        ["provider_refunded_at", textStartingBlank],
        // Two payment-state columns used by claims. `protected_state` mirrors
        // live work in plaintext for SQL consumers (pruning, orphan selection)
        // without decrypting. `payment_reference_index` is a blind index so
        // claims spot duplicate provider money. Current writes store both.
        // Blank historical rows make refunds fail closed until the bounded
        // owner-authenticated M11 copy runs.
        ["protected_state", textStartingBlank],
        ["payment_reference_index", textStartingBlank],
      ],
      // Admin rosters, exports, and refund-all candidate loading look up the
      // retained charge references for a listing's attendees
      // (attendee_id IN (...) AND payment_reference != ''). Leading with
      // attendee_id and covering payment_reference turns that into an index
      // range scan instead of a full scan of every retained payment row.
      indexes: [
        plainIndex(
          "idx_processed_payments_attendee_id",
          "attendee_id",
          "payment_reference",
        ),
        // Deliberately NOT unique. Two real rows can share one legacy
        // reference (F21 duplicates). Anchor-row mints get uniqueness from a
        // primary key derived from this value instead.
        plainIndex(
          "idx_processed_payments_reference_index",
          "payment_reference_index",
        ),
        {
          columns: ["attendee_id"],
          name: "idx_processed_payments_protected_attendee",
          where: sql`protected_state != ''`,
        },
      ],
      // FK declarations removed — libsql's FK enforcement breaks table
      // recreation migrations (PRAGMA foreign_keys is connection-scoped and
      // does not persist into batch operations on remote databases).
      // Referential integrity is enforced by application logic.
    },
  ],

  // The door's replay ledger for queued offline check-ins. One row per
  // delivery a hash admission claimed, keyed by the operation id and the
  // token digest together. The same pair that retries is one retry. The
  // same id beside another ticket's digest is another delivery, and it
  // claims its own row. A row keeps the listings its delivery admitted and
  // how many places that admission took. A retry answers the tier and the
  // quantity the first send put in. No ticket token and no guest detail
  // rests here. The digest is the delivery's own identity, and the
  // retention window bounds its stay.
  [
    "processed_scan_operations",
    {
      columns: [
        ["operation_id", text],
        ["token_hash", text],
        ["listing_ids", text],
        ["quantity", wholeNumber],
        ["created", text],
      ],
      indexes: [
        uniqueIndex(
          "idx_processed_scan_operations_delivery",
          "operation_id",
          "token_hash",
        ),
      ],
    },
  ],

  [
    "activity_log",
    {
      columns: [
        ...datedRowColumns,
        ["listing_id", wholeNumberOrNull],
        ["message", text],
        ["attendee_id", wholeNumberOrNull],
      ],
      indexes: [
        plainIndex("idx_activity_log_attendee_id", "attendee_id"),
        // Per-listing log reads filter on listing_id and order by id DESC.
        // Because id is AUTOINCREMENT (rowid), this index orders entries by
        // (listing_id, id). Newest-first reads use an index range scan with
        // no sort instead of scanning the whole log table.
        plainIndex("idx_activity_log_listing_id", "listing_id"),
      ],
    },
  ],

  [
    // SumUp only echoes an opaque checkout reference. The reference wraps
    // the order's data key and is only available from SumUp's API. The
    // site uses its HMAC as the public session id and as the lookup key.
    // Terminal rows are pruned on the SumUp retention clock. A DEFAULT on
    // wrapped_key lets ADD COLUMN self-heal pre-release dev DBs that used
    // the earlier plaintext shape.
    "sumup_checkouts",
    {
      columns: [
        ["reference_index", textKey],
        ["wrapped_key", textStartingBlank],
        ["metadata", text],
        ["sumup_id", textStartingBlank],
        ["created_at", text],
        // Checkout recovery state and next check time. States and transitions
        // live in shared/payment/sumup-recovery-machine-spec.ts. A NULL check
        // time stops further checks, used for rows without a checkout id or
        // rows with a final answer.
        ["recovery_state", defaulted(text, "staged")],
        ["next_check_at", textOrNull],
      ],
      indexes: [
        plainIndex("idx_sumup_checkouts_sumup_id", "sumup_id"),
        plainIndex(
          "idx_sumup_checkouts_next_check",
          "recovery_state",
          "next_check_at",
        ),
      ],
    },
  ],

  [
    // Free-text answers that a checkout from an earlier release staged
    // between checkout creation and payment. A current checkout keeps its
    // text in the sealed order instead. Sealed with DB_ENCRYPTION_KEY and
    // keyed by the HMAC of the session id that the checkout had. Settlement
    // deletes the row. Survivors prune on the payments clock. A Square row
    // also waits while its handle row stays, and for the webhook retries
    // after the end that the expiry task saw.
    // Drop the table in a later release, once no checkout from before this
    // release can still be paid.
    "checkout_pending_answers",
    /* jscpd:ignore-start -- static data, not code */
    {
      columns: [
        ["session_index", textKey],
        ["sealed", text],
        ["created_at", text],
        ["link_ends_at", textOrNull],
      ],
    },
    /* jscpd:ignore-end */
  ],

  [
    // The whole order of a Stripe or Square checkout, sealed under a fresh
    // key. Only the provider's copy of the checkout holds the token. The row
    // is keyed by the HMAC of the token. The data key is wrapped with the
    // token, so a database dump cannot open any row. A settled session keeps
    // only a receipt with no personal details. Cleanup uses the provider
    // checkout and retry windows. A Square row also holds a hash of the
    // session id, so cleanup uses Square's longer window.
    "checkout_bundles",
    /* jscpd:ignore-start -- static data, not code */
    {
      columns: [
        ["token_index", textKey],
        ["wrapped_key", text],
        ["sealed", text],
        ["created_at", text],
        ["session_index", textOrNull],
      ],
      indexes: [plainIndex("idx_checkout_bundles_created_at", "created_at")],
    },
    /* jscpd:ignore-end */
  ],

  [
    // One cancel handle per unpaid Square checkout: the payment link id,
    // sealed with DB_ENCRYPTION_KEY and keyed by the HMAC of the session id.
    // The expiry task deletes it when Square says the link ended, was
    // already gone, or was paid. Settlement also deletes it. The state words
    // and moves are declared in shared/payment/square-link-end-machine-spec.ts.
    "square_link_ends",
    {
      columns: [
        ["session_index", textKey],
        ["sealed_handle", text],
        ["link_ends_at", text],
        ["next_attempt_at", text],
        ...statefulColumns,
      ],
      indexes: [
        plainIndex(
          "idx_square_link_ends_next_attempt",
          "state",
          "next_attempt_at",
        ),
      ],
    },
  ],
]);
/* jscpd:ignore-end */
