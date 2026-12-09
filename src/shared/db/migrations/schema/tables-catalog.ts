// effects: pure
/** Catalog tables: groups, modifiers, listing hierarchy, holidays, api keys. */

import {
  attendeeIdColumn,
  slugNamedEntityColumns,
  sortOrderColumn,
} from "./columns.ts";
import {
  defaulted,
  real,
  rowId,
  text,
  textOrNull,
  textStartingBlank,
  wholeNumber,
  wholeNumberOrNull,
  wholeNumberStartingAtOne,
  wholeNumberStartingAtZero,
} from "./scalar-columns.ts";
import { declaredTables, plainIndex, uniqueIndex } from "./types.ts";

/* jscpd:ignore-start -- static table schema data, not code */
export const catalogTables = declaredTables([
  [
    "groups",
    {
      columns: [
        ...slugNamedEntityColumns,
        ["description", textStartingBlank],
        ["terms_and_conditions", textStartingBlank],
        ["max_attendees", wholeNumberStartingAtZero],
        ["hidden", wholeNumberStartingAtZero],
        ["is_package", wholeNumberStartingAtZero],
        ["hide_package_listings", wholeNumberStartingAtZero],
        ["scan_checks_in_all_listings", wholeNumberStartingAtZero],
        ["show_hidden_listings", wholeNumberStartingAtOne],
      ],
      indexes: [uniqueIndex("idx_groups_slug_index", "slug_index")],
    },
  ],

  [
    // Public catalog categories. The slug and name are sealed, and the slug
    // has its blind index so a public URL resolves without decrypting every
    // row. A parent makes a tree. The order places siblings. No FKs (house
    // style): the category delete path removes the links and refuses while
    // child categories exist.
    "categories",
    {
      columns: [
        ...slugNamedEntityColumns,
        ["description", textStartingBlank],
        sortOrderColumn,
        ["parent_category_id", wholeNumberOrNull],
      ],
      indexes: [
        uniqueIndex("idx_categories_slug_index", "slug_index"),
        plainIndex(
          "idx_categories_parent_order",
          "parent_category_id",
          "sort_order",
        ),
      ],
    },
  ],

  [
    // Many-to-many membership between categories and listings: one row means
    // listing_id sits in category_id at `sort_order`. A listing can sit in
    // several categories. The category delete path removes its rows.
    "category_listings",
    {
      columns: [
        ["category_id", wholeNumber],
        ["listing_id", wholeNumber],
        sortOrderColumn,
      ],
      indexes: [
        uniqueIndex("idx_category_listings_pair", "category_id", "listing_id"),
        plainIndex("idx_category_listings_listing", "listing_id"),
        plainIndex("idx_category_listings_order", "category_id", "sort_order"),
      ],
    },
  ],

  [
    // Many-to-many membership between categories and groups: one row means
    // group_id sits in category_id at `sort_order`. A group can sit in
    // several categories. Category and group delete paths remove its rows.
    "category_groups",
    {
      columns: [
        ["category_id", wholeNumber],
        ["group_id", wholeNumber],
        sortOrderColumn,
      ],
      indexes: [
        uniqueIndex("idx_category_groups_pair", "category_id", "group_id"),
        plainIndex("idx_category_groups_group", "group_id"),
        plainIndex("idx_category_groups_order", "category_id", "sort_order"),
      ],
    },
  ],

  [
    // Many-to-many membership between groups and listings: one row means
    // listing_id belongs to group_id. A listing can sit in several groups at
    // once. No FKs (house style). The app keeps it consistent and delete paths
    // prune both sides. `quantity` is units per package (at least 1, default
    // 1). Flat price overrides live in `listing_prices` ("group" dimension).
    // The PK covers group→listings lookups. The extra index serves
    // listing→groups.
    "group_listings",
    {
      columns: [
        ["group_id", wholeNumber],
        ["listing_id", wholeNumber],
        ["quantity", wholeNumberStartingAtOne],
      ],
      indexes: [
        uniqueIndex("idx_group_listings_pair", "group_id", "listing_id"),
        plainIndex("idx_group_listings_listing", "listing_id"),
      ],
    },
  ],

  [
    "modifiers",
    {
      columns: [
        ["id", rowId],
        ["name", text],
        ["calc_kind", text],
        ["calc_value", real],
        ["direction", text],
        ["active", wholeNumberStartingAtOne],
        ["trigger", defaulted(text, "automatic")],
        ["code", textStartingBlank],
        ["code_index", textOrNull],
        ["scope", defaulted(text, "all")],
        ["stock", wholeNumberOrNull],
        ["max_per_order", wholeNumberOrNull],
        ["min_subtotal", wholeNumberStartingAtZero],
        ["min_visits", wholeNumberStartingAtZero],
        // Precomputed count aggregates over modifier_usages, maintained by
        // MODIFIER_AGGREGATE_TRIGGERS so admin reads skip SUM/COUNT queries.
        // Column total_uses is SUM(quantity) and usage_count is COUNT(*).
        // Answer-triggered modifiers record usages here too for cumulative
        // totals. Money (total_revenue) is projected from transfers as
        // balanceOf(modifier:M) at read time (see modifierRevenueSubquery).
        ["total_uses", wholeNumberStartingAtZero],
        ["usage_count", wholeNumberStartingAtZero],
      ],
      indexes: [plainIndex("idx_modifiers_code_index", "code_index")],
    },
  ],

  [
    "modifier_listings",
    {
      columns: [
        ["modifier_id", wholeNumber],
        ["listing_id", wholeNumber],
      ],
      indexes: [
        uniqueIndex("idx_modifier_listings_pair", "modifier_id", "listing_id"),
        plainIndex("idx_modifier_listings_listing", "listing_id"),
      ],
    },
  ],

  [
    // Child→parent edges between listings: a row means child_listing_id is a
    // chooseable child of parent_listing_id. No FKs (house style). The app keeps
    // it consistent and deleteListing prunes both sides. The unique pair index
    // serves parent→children lookups. The extra index serves child→parents.
    "listing_parents",
    {
      columns: [
        ["parent_listing_id", wholeNumber],
        ["child_listing_id", wholeNumber],
      ],
      indexes: [
        uniqueIndex(
          "idx_listing_parents_pair",
          "parent_listing_id",
          "child_listing_id",
        ),
        plainIndex("idx_listing_parents_child", "child_listing_id"),
      ],
    },
  ],

  [
    "modifier_groups",
    {
      columns: [
        ["modifier_id", wholeNumber],
        ["group_id", wholeNumber],
      ],
      indexes: [
        uniqueIndex("idx_modifier_groups_pair", "modifier_id", "group_id"),
        plainIndex("idx_modifier_groups_group", "group_id"),
      ],
    },
  ],

  [
    "modifier_usages",
    {
      columns: [
        ["id", rowId],
        ["modifier_id", wholeNumber],
        attendeeIdColumn,
        ["quantity", wholeNumber],
        ["amount_applied", wholeNumber],
        ["created", text],
      ],
      indexes: [
        plainIndex("idx_modifier_usages_modifier", "modifier_id"),
        plainIndex("idx_modifier_usages_attendee", "attendee_id"),
      ],
    },
  ],

  [
    "holidays",
    {
      columns: [
        ["id", rowId],
        ["name", text],
        ["start_date", text],
        ["end_date", text],
      ],
    },
  ],

  [
    "api_keys",
    {
      columns: [
        ["id", rowId],
        ["user_id", wholeNumber],
        ["key_index", text],
        ["wrapped_data_key", text],
        ["name", text],
        ["created", text],
        ["last_used", textStartingBlank],
      ],
      indexes: [uniqueIndex("idx_api_keys_key_index", "key_index")],
    },
  ],

  [
    // One permanent redirect from a missing page. `from_index` is the blind
    // index of the page's key, so a request finds its row without decrypting.
    // `from_path` and `to_url` hold env-key ciphertext. `to_index` is the blind
    // index of the page that the redirect enters, and is null for another
    // site. The insert reads both indexes, so no redirect enters a redirect. Only
    // an add reads `to_index`, so it has no index of its own.
    "redirects",
    {
      columns: [
        ["id", rowId],
        ["from_index", text],
        ["from_path", text],
        ["to_url", text],
        ["to_index", textOrNull],
      ],
      indexes: [uniqueIndex("idx_redirects_from_index", "from_index")],
    },
  ],
]);
/* jscpd:ignore-end */
