// effects: pure
/** Core schema tables: system config, auth, listings, assets, rate limits. */

import { sql } from "#db/sql.ts";
import {
  datedRowColumns,
  itemLinkColumns,
  recurringOfferColumns,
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
  wholeNumberOrNull,
  wholeNumberStartingAtOne,
  wholeNumberStartingAtZero,
} from "./scalar-columns.ts";
import { declaredTables, plainIndex, uniqueIndex } from "./types.ts";
import { SCHEMA_MIGRATIONS_TABLE } from "./version.ts";

/* jscpd:ignore-start -- static table schema data, not code */
export const coreTables = declaredTables([
  [
    "settings",
    {
      columns: [
        ["key", textKey],
        ["value", text],
      ],
    },
  ],

  [
    SCHEMA_MIGRATIONS_TABLE,
    {
      columns: [
        ["id", textKey],
        ["description", text],
        ["applied_at", text],
      ],
    },
  ],

  [
    "maintenance_tasks",
    {
      columns: [
        ["name", textKey],
        ["checkpoint", textOrNull],
        ["completed_at", wholeNumberOrNull],
        ["next_run_at", wholeNumber],
        ["lease_token", textOrNull],
        ["lease_expires_at", wholeNumberOrNull],
        ["last_started_at", wholeNumberOrNull],
        [
          "last_finished_at",
          checked(sql`(lease_token IS NULL) = (lease_expires_at IS NULL)`)(
            wholeNumberOrNull,
          ),
        ],
      ],
      indexes: [
        plainIndex(
          "idx_maintenance_tasks_due",
          "next_run_at",
          "lease_expires_at",
          "name",
        ),
      ],
    },
  ],

  [
    "listings",
    {
      columns: [
        ...datedRowColumns,
        ["max_attendees", wholeNumber],
        ["book_now_text", textStartingBlank],
        ["thank_you_url", textOrNull],
        ["unit_price", wholeNumberOrNull],
        ...recurringOfferColumns,
        ["max_quantity", wholeNumberStartingAtOne],
        ["min_quantity", wholeNumberStartingAtOne],
        ["webhook_url", textOrNull],
        ["slug", textOrNull],
        ["slug_index", textOrNull],
        ["active", wholeNumberStartingAtOne],
        ["fields", defaulted(text, "email")],
        ["closes_at", textOrNull],
        ["name", textStartingBlank],
        ["description", textStartingBlank],
        ["listing_type", defaulted(text, "standard")],
        [
          "bookable_days",
          defaulted(
            text,
            '["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"]',
          ),
        ],
        ["minimum_days_before", wholeNumberStartingAtOne],
        ["maximum_days_after", defaulted(wholeNumber, 90)],
        ["date", textStartingBlank],
        ["location", textStartingBlank],
        ["attachment_url", textStartingBlank],
        ["attachment_name", textStartingBlank],
        ["non_transferable", wholeNumberStartingAtZero],
        ["can_pay_more", wholeNumberStartingAtZero],
        ["hidden", wholeNumberStartingAtZero],
        ["purchase_only", wholeNumberStartingAtZero],
        ["assign_built_site", wholeNumberStartingAtZero],
        ["max_price", wholeNumberStartingAtZero],
        ["months_per_unit", wholeNumberStartingAtZero],
        ["initial_site_months", wholeNumberStartingAtZero],
        ["duration_days", wholeNumberStartingAtOne],
        ["customisable_days", wholeNumberStartingAtZero],
        // Per-day-count prices live in the listing_prices "day_count" dimension
        // and project back on read via a json_group_object subquery. The
        // `unit_price` column stays as the hot-path base price, mirrored by the
        // "base" row.
        ["uses_logistics", wholeNumberStartingAtZero],
        ["use_defaults", wholeNumberStartingAtZero],
        ["bookable_alone", wholeNumberStartingAtZero],
        // Precomputed counts over listing_attendees, kept by
        // LISTING_AGGREGATE_TRIGGERS so listing reads and active stats never
        // COUNT listing_attendees. The `booked_quantity` column stores
        // SUM(quantity), and `tickets_count` counts real-ticket rows
        // (quantity > 0) for this listing. Zero-quantity sentinels keep their
        // link but are not tickets (see TICKET_COUNTS_PREDICATE). Income
        // projects from the transfers ledger (gross credits to
        // revenue:<listingId>) at read time.
        ["booked_quantity", wholeNumberStartingAtZero],
        ["tickets_count", wholeNumberStartingAtZero],
        // The place an operator dragged the listing to. A new listing starts
        // at 0, so it shows first, in the automatic order.
        sortOrderColumn,
      ],
      indexes: [uniqueIndex("idx_listings_slug_index", "slug_index")],
    },
  ],

  [
    // Generalised per-listing pricing keyed by a pricing dimension. `price_type`
    // names the dimension (for example, "base", "day_count", "group",
    // "group_day", or reserved "start_day"). `price_id` selects within it (""
    // for base, day count "2", group id, "<groupId>/<n>", or a weekday). One
    // row per (listing, dimension, key) allows future dimensions with no schema
    // change. "base" mirrors `listings.unit_price` for hot-path reads.
    // "day_count", "group", and "group_day" are the SOURCE of truth.
    "listing_prices",
    {
      columns: [
        ["listing_id", wholeNumber],
        ["price_type", text],
        ["price_id", textStartingBlank],
        ["unit_price", wholeNumber],
      ],
      indexes: [
        uniqueIndex(
          "idx_listing_prices_key",
          "listing_id",
          "price_type",
          "price_id",
        ),
        plainIndex("idx_listing_prices_listing", "listing_id"),
      ],
    },
  ],

  [
    "logistics_agents",
    {
      columns: [
        ["id", rowId],
        ["name", text],
      ],
    },
  ],

  [
    "users",
    {
      columns: [
        ["id", rowId],
        ["username_hash", text],
        ["username_index", text],
        ["password_hash", textStartingBlank],
        ["wrapped_data_key", textOrNull],
        ["admin_level", text],
        ["invite_code_hash", textOrNull],
        ["invite_expiry", textOrNull],
        // KEK derivation scheme for wrapped_data_key. Version 1 is legacy (KEK
        // from the stored password hash, so a DB dump + DB_ENCRYPTION_KEY can
        // re-derive it). Version 2 is password-bound (KEK from the raw
        // password, never stored). New activated users start at 2. Legacy rows
        // upgrade lazily on the owner's next login.
        ["kek_version", wholeNumberStartingAtOne],
        // DATA_KEY wrapped under the single-use invite code for self-activation
        // at /join. Users unwrap with the code, then re-wrap under their new
        // password KEK. NULL once activated. The code is stored hashed only, so
        // a DB dump cannot unwrap it.
        ["invite_wrapped_data_key", textOrNull],
      ],
      indexes: [uniqueIndex("idx_users_username_index", "username_index")],
    },
  ],

  [
    "sessions",
    {
      columns: [
        ["token", textKey],
        ["csrf_token", text],
        ["expires", wholeNumber],
        ["wrapped_data_key", textOrNull],
        ["user_id", wholeNumberOrNull],
      ],
    },
  ],

  [
    // First-class uploaded images. All string columns are encrypted with the
    // same DB_ENCRYPTION_KEY-backed helpers as listings/groups. Filenames are
    // storage object keys, not public URLs.
    "images",
    {
      columns: [
        ["id", rowId],
        ["name", textStartingBlank],
        ["filename", checked(sql`filename <> ''`)(text)],
        ["filename_thumb", checked(sql`filename_thumb <> ''`)(text)],
        ["alt_text", textStartingBlank],
        [
          "delete_pending",
          checked(sql`delete_pending IN (0, 1)`)(wholeNumberStartingAtZero),
        ],
      ],
    },
  ],

  [
    // Ordered, reusable image attachments linking one image to one listing or
    // group. No FKs (house style). Delete paths prune these rows explicitly,
    // and the unique key prevents duplicate use on one item.
    "image_uses",
    {
      columns: [["image_id", wholeNumber], ...itemLinkColumns],
      indexes: [
        plainIndex(
          "idx_image_uses_item_order",
          "item_type",
          "item_id",
          "sort_order",
        ),
        uniqueIndex(
          "idx_image_uses_unique",
          "image_id",
          "item_type",
          "item_id",
        ),
      ],
    },
  ],

  [
    // Many-to-many link between agent users and the logistics agents
    // (vans/crews) they drive. One user can cover several agents and one
    // agent can be driven by several users. No FKs (see note on
    // listing_attendees). Application logic and indexes keep it consistent,
    // and both deleteUser and logistics-agent deletion prune their rows.
    "user_logistics_agents",
    {
      columns: [
        ["id", rowId],
        ["user_id", wholeNumber],
        ["agent_id", wholeNumber],
      ],
      indexes: [
        uniqueIndex("idx_user_logistics_agents_unique", "user_id", "agent_id"),
        plainIndex("idx_user_logistics_agents_agent_id", "agent_id"),
      ],
    },
  ],

  [
    "login_attempts",
    {
      columns: [
        ["ip", textKey],
        ["attempts", wholeNumberStartingAtZero],
        ["locked_until", wholeNumberOrNull],
        ["last_attempt", wholeNumberStartingAtZero],
      ],
      indexes: [
        plainIndex("idx_login_attempts_locked_until", "locked_until"),
        plainIndex("idx_login_attempts_last_attempt", "last_attempt"),
      ],
    },
  ],

  [
    "token_attempts",
    {
      columns: [
        ["ip", textKey],
        ["recent_tokens", defaulted(text, "[]")],
        ["locked_until", wholeNumberOrNull],
        ["window_start", wholeNumberStartingAtZero],
        ["last_attempt", wholeNumberStartingAtZero],
      ],
      indexes: [plainIndex("idx_token_attempts_last_attempt", "last_attempt")],
    },
  ],
]);
/* jscpd:ignore-end */
