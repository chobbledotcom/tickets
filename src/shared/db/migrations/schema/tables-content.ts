// effects: pure
/** Content, communications, ledger, and page tables. */

import { sql } from "#db/sql.ts";
import {
  attendeeIdColumn,
  datedRowColumns,
  itemLinkColumns,
  itemTargetColumns,
  slugNamedEntityColumns,
  sortOrderColumn,
} from "./columns.ts";
import {
  checked,
  defaulted,
  rowId,
  text,
  textKey,
  textOrNull,
  textStartingBlank,
  wholeNumber,
  wholeNumberStartingAtNull,
  wholeNumberStartingAtZero,
} from "./scalar-columns.ts";
import { declaredTables, plainIndex, uniqueIndex } from "./types.ts";

/* jscpd:ignore-start -- static table schema data, not code */
const reviewsTable = [
  // Customer reviews shown on the public /reviews page. The reviewer name,
  // review text, and URL are env-key ciphertext. `url_index` is the HMAC
  // blind index of the URL, so the URL stays unique without being stored in
  // the clear. Rating and date stay plaintext so the page sorts without
  // decrypting every row. A review can have no rating and no URL: both
  // columns then hold nothing, and the unique index allows many empty rows.
  "reviews",
  {
    columns: [
      ["id", rowId],
      ["name", text],
      [
        "rating",
        checked(sql`rating BETWEEN 1 AND 5`)(wholeNumberStartingAtNull),
      ],
      ["date", text],
      ["text", text],
      ["url", textOrNull],
      ["url_index", textOrNull],
    ],
    indexes: [uniqueIndex("idx_reviews_url_index", "url_index")],
  },
] as const;

/** The records a review talks about. A review can appear on a product,
 *  category, news post, or page. No sort order: the public page shows the
 *  linked reviews newest first. */
const reviewUsesTable = [
  "review_uses",
  {
    columns: [["review_id", wholeNumber], ...itemTargetColumns],
    indexes: [
      {
        columns: ["item_type", "item_id"],
        name: "idx_review_uses_item",
      },
      uniqueIndex(
        "idx_review_uses_unique",
        "review_id",
        "item_type",
        "item_id",
      ),
    ],
  },
] as const;

export const contentTables = declaredTables([
  [
    // Per-contact marketing preferences, contact history, and visit counts,
    // keyed by an opaque HMAC blind index. Public checkout and unsubscribe paths
    // read the plaintext operational scalars. Richer outreach stats stay in the
    // owner-keypair-encrypted stats_blob.
    "contact_preferences",
    {
      columns: [
        ["contact_hash", textKey],
        ["unsubscribed", wholeNumberStartingAtZero],
        ["visits", wholeNumberStartingAtZero],
        ["public_booking_count", wholeNumberStartingAtZero],
        ["admin_booking_count", wholeNumberStartingAtZero],
        ["stats_blob", textStartingBlank],
        ["attendee_tokens_blob", textStartingBlank],
        ["last_activity", wholeNumberStartingAtZero],
      ],
      indexes: [
        plainIndex("idx_contact_prefs_unsubscribed", "unsubscribed"),
        plainIndex("idx_contact_prefs_last_activity", "last_activity"),
      ],
    },
  ],

  [
    // Reusable email templates — subject and body stored as owner-keypair-
    // encrypted blobs so the operator cannot read content without the owner's
    // password. Encryption/decryption is handled at the route layer (same
    // approach as bulk_email_draft in settings).
    "email_templates",
    {
      columns: [
        ["id", rowId],
        ["subject", text],
        ["body", text],
      ],
    },
  ],

  [
    // Lean, PII-free map from the gateway's message id to the attendee it was
    // sent to, so delivery/failure webhooks can be logged against the right
    // attendee. Message content and recipient numbers live only in the
    // (encrypted) activity log — never here. Rows are deleted on a terminal
    // status event and pruned by age as a backstop.
    "sms_messages",
    {
      columns: [
        ["id", rowId],
        attendeeIdColumn,
        ["listing_id", wholeNumber],
        ["provider_id", text],
        ["created", text],
      ],
      indexes: [
        plainIndex("idx_sms_messages_provider_id", "provider_id"),
        plainIndex("idx_sms_messages_created", "created"),
      ],
    },
  ],

  [
    // Short-lived inbound idempotency ledger keyed by the gateway's stable
    // inbound id. Contains no SMS content or sender number.
    "processed_sms_inbound",
    {
      columns: [
        ["webhook_id", textKey],
        ["created", text],
      ],
      indexes: [plainIndex("idx_processed_sms_inbound_created", "created")],
    },
  ],

  [
    // Double-entry ledger: each row moves a positive `amount` from a
    // (source_type, source_id) account to a (dest_type, dest_id) account at
    // occurred_at (business time). Normal checkout and refund flows post
    // immutable rows. Owner-only maintenance can edit or delete rows explicitly.
    // Balances are always derived. No PII or provider ids are stored in clear:
    // `reference` is an opaque HMAC, and any memo that can carry PII is
    // owner-key encrypted before storage. No FKs, so erasing an attendee never
    // cascades here.
    "transfers",
    {
      columns: [
        ["id", rowId],
        ["source_type", text],
        ["source_id", text],
        ["dest_type", text],
        ["dest_id", text],
        ["amount", checked(sql`amount > 0`)(wholeNumber)],
        // Epoch-millis: the indexed time column then sorts/ranges chronologically
        // with integer comparisons at high row counts. The host stores any ISO
        // instant as its epoch-millis and reads it back canonical (see
        // shared/validation/timestamp.ts).
        ["occurred_at", wholeNumber],
        ["recorded_at", wholeNumber],
        ["reference", text],
        ["event_group", text],
        ["kind", textStartingBlank],
        ["memo", textStartingBlank],
        ["reverses_id", wholeNumberStartingAtNull],
        // Event group of the booking order that a refund leg reverses. Per-order
        // refunded reads join on it to separate orders of one listing. Empty on
        // non-refund legs.
        ["reverses_group", textStartingBlank],
        ["posted_by", defaulted(text, "system")],
      ],
      indexes: [
        // Idempotency: one row per opaque reference (the ON CONFLICT target).
        uniqueIndex("idx_transfers_reference", "reference"),
        // Balance projections scan by account.
        plainIndex("idx_transfers_source", "source_type", "source_id"),
        plainIndex("idx_transfers_dest", "dest_type", "dest_id"),
        // Period reports and statement ordering.
        plainIndex("idx_transfers_occurred_at", "occurred_at"),
        // Order-scoped guards/refunds group by event.
        plainIndex("idx_transfers_event_group", "event_group"),
        // At most one void per original: a non-NULL reverses_id is unique
        // (SQLite treats NULLs as distinct, so ordinary transfers are free).
        uniqueIndex("idx_transfers_reverses_id", "reverses_id"),
        // The per-order refunded projection scans by the reversed order.
        plainIndex("idx_transfers_reverses_group", "reverses_group"),
      ],
    },
  ],

  [
    // First-class service-cost records: one row per `recordServiceCost` call,
    // linking the cost's ledger leg to the servicing event that recorded it.
    // `listing_id` is NULL when the cost targets `business_cost:<servicingId>`
    // instead of a listing. `transfer_id` is the original `service_cost` leg.
    // Edits post adjustment legs keyed to it by memo. `getServicingCosts` sums
    // the leg and its adjustments for each record's current amount.
    "service_costs",
    {
      columns: [
        ["id", rowId],
        ["servicing_attendee_id", wholeNumber],
        [
          "listing_id",
          checked(sql`listing_id IS NULL OR listing_id > 0`)(
            wholeNumberStartingAtNull,
          ),
        ],
        ["transfer_id", wholeNumber],
        ["occurred_at", text],
        ["memo", textStartingBlank],
        ["created", text],
      ],
      indexes: [
        plainIndex("idx_service_costs_servicing", "servicing_attendee_id"),
        uniqueIndex("idx_service_costs_transfer", "transfer_id"),
      ],
    },
  ],

  [
    // User-created content pages. All free text is stored encrypted. Column
    // slug_index is the plaintext HMAC blind index. Column sort_order positions
    // the page among root-level pages.
    "site_pages",
    {
      columns: [
        ...slugNamedEntityColumns,
        ["meta_title", textStartingBlank],
        ["meta_description", textStartingBlank],
        ["content", textStartingBlank],
        sortOrderColumn,
        ["hidden", wholeNumberStartingAtZero],
      ],
      indexes: [uniqueIndex("idx_site_pages_slug_index", "slug_index")],
    },
  ],

  [
    // News posts shown on the public /news page. All free text (including slug)
    // is stored encrypted. Plaintext `created` supports newest-first order and
    // RSS pubDate without decrypting. Plaintext HMAC `slug_index` lets
    // `/news/:slug` load a post by slug without decrypting.
    "news_posts",
    {
      columns: [
        ...datedRowColumns,
        ["slug", textStartingBlank],
        ["slug_index", textStartingBlank],
        ["name", text],
        ["meta_title", textStartingBlank],
        ["meta_description", textStartingBlank],
        ["snippet", textStartingBlank],
        ["content", textStartingBlank],
      ],
      indexes: [
        plainIndex("idx_news_posts_created", "created"),
        uniqueIndex("idx_news_posts_slug_index", "slug_index"),
      ],
    },
  ],

  reviewsTable,
  reviewUsesTable,

  [
    // Ordered membership edges: a listing/group/page sits inside a page. The
    // single-parent invariant for `page` items is enforced in application code
    // (the schema cannot express a partial-unique index).
    "site_page_items",
    {
      columns: [["page_id", wholeNumber], ...itemLinkColumns],
      indexes: [
        plainIndex("idx_site_page_items_page", "page_id", "sort_order"),
        uniqueIndex(
          "idx_site_page_items_key",
          "page_id",
          "item_type",
          "item_id",
        ),
        plainIndex("idx_site_page_items_child_page", "item_type", "item_id"),
      ],
    },
  ],

  [
    // Address-lookup result cache. Column search_index is the HMAC blind index
    // of "provider:normalised-search". Column results holds the encrypted JSON
    // array of address lines so dumps never expose queries or results. Rows
    // expire after ADDRESS_CACHE_DAYS, filtered on read and deleted by pruning.
    "address_cache",
    {
      columns: [
        ["id", rowId],
        ["search_index", text],
        ["results", text],
        ["created", text],
      ],
      indexes: [
        uniqueIndex("idx_address_cache_search_index", "search_index"),
        plainIndex("idx_address_cache_created", "created"),
      ],
    },
  ],
  /* jscpd:ignore-end */
]);
