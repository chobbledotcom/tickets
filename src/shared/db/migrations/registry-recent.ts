/** The migrations of 2026-08 onward, in run order. Part two of the registry
 * (see registry.ts). */
import { entry, type MigrationRegistryEntry } from "./registry-load.ts";

/* jscpd:ignore-start -- one loader line per migration module, import-block-like by nature */
export const ENTRIES_RECENT: MigrationRegistryEntry[] = [
  entry(
    "2026-08-04_login_attempt_stamp",
    () => import("./2026-08-04_login_attempt_stamp.ts"),
  ),
  // Everything the durable refund authority needs, in one migration. It drops
  // the dormant payment-record tables before the declarative apply reaches
  // them. This release redefines those tables, and the apply can only ADD
  // COLUMN to a table that already exists. The apply cannot drop the columns
  // the redefinition removed. SQLite refuses the NOT NULL columns it adds to
  // a table that holds rows. Splitting this work apart is what let an
  // upgrade break, so keep the drop and the apply in the same migration.
  entry(
    "2026-08-10_refund_authority_records",
    () => import("./2026-08-10_refund_authority_records.ts"),
  ),
  entry(
    "2026-08-18_sumup_recovery_state",
    () => import("./2026-08-18_sumup_recovery_state.ts"),
  ),
  // The per-order join the refunded projection reads: names the booking order
  // each refund leg reverses, backfilled over every stored refund leg.
  entry(
    "2026-09-11_refund_order_link",
    () => import("./2026-09-11_refund_order_link.ts"),
  ),
  entry(
    "2026-09-14_group_show_hidden_listings",
    () => import("./2026-09-14_group_show_hidden_listings.ts"),
  ),
  // The group scanner's door preference: one listing per scan, or every
  // listing at once when the group's checkbox says so.
  entry(
    "2026-09-15_group_scan_checks_in_all_listings",
    () => import("./2026-09-15_group_scan_checks_in_all_listings.ts"),
  ),
  entry(
    "2026-09-28_answers_at_booking",
    () => import("./2026-09-28_answers_at_booking.ts"),
  ),
  entry(
    "2026-09-29_checkout_pending_answers",
    () => import("./2026-09-29_checkout_pending_answers.ts"),
  ),
  // checked_in flips from a 0/1 flag to a count of admitted tickets.
  entry(
    "2026-09-30_checked_in_count",
    () => import("./2026-09-30_checked_in_count.ts"),
  ),
  // One sealed cancel handle per unpaid Square checkout, so the expiry task
  // can end the link at the checkout window.
  entry(
    "2026-10-01_square_link_ends",
    () => import("./2026-10-01_square_link_ends.ts"),
  ),
  // The per-purchase quantity floor, defaulting every existing listing to 1.
  entry(
    "2026-10-05_listing_min_quantity",
    () => import("./2026-10-05_listing_min_quantity.ts"),
  ),
  // Repair the holiday dates the pre-2476 mapper stored unpadded.
  entry(
    "2026-10-07_holiday_date_padding",
    () => import("./2026-10-07_holiday_date_padding.ts"),
  ),
  // The saved flag the CSP builder reads, backfilled by scanning the stored
  // stylesheet once.
  entry(
    "2026-10-11_custom_css_bunny_fonts",
    () => import("./2026-10-11_custom_css_bunny_fonts.ts"),
  ),
  // The per-booking flags that mark an owed confirmation email or webhook
  // send, so a failed send is visible instead of silent.
  entry(
    "2026-10-12_pending_notification_flags",
    () => import("./2026-10-12_pending_notification_flags.ts"),
  ),
  // The listing contact fields in the one stored form, so the badge SQL can
  // compare whole tokens the way the parser reads them.
  entry(
    "2026-10-12_listing_fields_trim",
    () => import("./2026-10-12_listing_fields_trim.ts"),
  ),
  // The page editor's Hidden flag: one stored page drops out of the public
  // menus and the sitemap and answers with a noindex robots tag.
  entry(
    "2026-10-19_site_page_hidden",
    () => import("./2026-10-19_site_page_hidden.ts"),
  ),
  // The door's replay ledger for queued offline check-in deliveries.
  entry(
    "2026-10-20_processed_scan_operations",
    () => import("./2026-10-20_processed_scan_operations.ts"),
  ),
  // The partial index the dashboard count seeks, so the count reads the few
  // flagged attendees instead of every attendee row.
  entry(
    "2026-10-26_attendees_pending_flags_index",
    () => import("./2026-10-26_attendees_pending_flags_index.ts"),
  ),
  // A note can now be about a group or a listing, as well as an attendee. The
  // system_notes CHECK is built from NOTE_ENTITIES, so it must name all three.
  entry(
    "2026-10-27_note_entities_group_listing",
    () => import("./2026-10-27_note_entities_group_listing.ts"),
  ),
  entry(
    "2026-10-27_booking_tax_assessments",
    () => import("./2026-10-27_booking_tax_assessments.ts"),
  ),
  // The dormant buyer-bearing payment tables accept DB-key enc:1 ciphertext.
  // Nothing has ever written them, so this release drops the empty tables and
  // the declarative apply recreates them demanding owner-key hyb:1.
  entry(
    "2026-10-28_dormant_payment_owner_key",
    () => import("./2026-10-28_dormant_payment_owner_key.ts"),
  ),
  // The admin-only directory of places records are also kept, the links from
  // one record to its id there, and the feature that shows the directory.
  entry(
    "2026-11-03_external_sources",
    () => import("./2026-11-03_external_sources.ts"),
  ),
  // Invoices: a frozen rendered body, a status, and a non-expiring share
  // token.
  entry("2026-11-03_invoices", () => import("./2026-11-03_invoices.ts")),
  // The second each site's latest database key rotation removed every old key,
  // so only that rotation's timer link makes the new key.
  entry(
    "2026-11-10_database_key_rotation_started",
    () => import("./2026-11-10_database_key_rotation_started.ts"),
  ),
  // A ticket can carry a recurring price, and a booking row keeps the Stripe
  // subscription plan of the person who bought it.
  entry(
    "2026-11-10_subscriptions",
    () => import("./2026-11-10_subscriptions.ts"),
  ),
  // The place an operator drags a listing to. Every listing starts at 0.
  entry(
    "2026-11-21_listing_sort_order",
    () => import("./2026-11-21_listing_sort_order.ts"),
  ),
  // The whole order of a Stripe or Square checkout rests in a sealed row, and
  // the provider's metadata holds only the key that opens it.
  entry(
    "2026-11-22_checkout_bundles",
    () => import("./2026-11-22_checkout_bundles.ts"),
  ),
  // Redirects from a missing page to a new address. The count of redirects
  // rides in the settings, so no page reads the table to show it.
  entry("2026-11-23_redirects", () => import("./2026-11-23_redirects.ts")),
  // Subscription reads seek the subscribed booking rows.
  entry(
    "2026-11-24_subscription_index",
    () => import("./2026-11-24_subscription_index.ts"),
  ),
  // Customer reviews: a sealed row per review, with a unique blind index over
  // the review URL.
  entry("2026-11-26_reviews", () => import("./2026-11-26_reviews.ts")),
  // A free-text question can ask once for each booked listing. The answer of
  // one listing names its booking row.
  entry(
    "2026-11-27_question_answer_level",
    () => import("./2026-11-27_question_answer_level.ts"),
  ),
  // Attendee lists seek the sites of their plan buyers.
  entry(
    "2026-11-29_built_site_buyer_index",
    () => import("./2026-11-29_built_site_buyer_index.ts"),
  ),
  // A review can name the product, category, news post, or page it is about.
  entry("2026-11-30_review_uses", () => import("./2026-11-30_review_uses.ts")),
  // An external source can link to a review as well as an attendee.
  entry(
    "2026-12-03_external_review_links",
    () => import("./2026-12-03_external_review_links.ts"),
  ),
  // The optional words on a listing's public booking button.
  entry(
    "2026-12-04_listing_book_now_text",
    () => import("./2026-12-04_listing_book_now_text.ts"),
  ),
  // Backfill booking-level answer snapshots for bookings made before
  // answers_at_booking existed, so reads need no legacy fallback.
  entry(
    "2026-12-05_backfill_answers_at_booking",
    () => import("./2026-12-05_backfill_answers_at_booking.ts"),
  ),
  // An attribute names the kinds of record that it is offered to. Any kind of
  // record can select an option.
  entry(
    "2026-12-07_attribute_option_links",
    () => import("./2026-12-07_attribute_option_links.ts"),
  ),
  // Categories and their ordered listing links.
  entry("2026-12-07_categories", () => import("./2026-12-07_categories.ts")),
  // The places that hold warehouse stock, one inside another.
  entry(
    "2026-12-08_stock_locations",
    () => import("./2026-12-08_stock_locations.ts"),
  ),
  entry(
    "2026-12-08_subscribed_booking_index",
    () => import("./2026-12-08_subscribed_booking_index.ts"),
  ),
  // The things that the warehouse holds.
  entry("2026-12-09_stock_items", () => import("./2026-12-09_stock_items.ts")),
  // The status of a stock item, and the history of its changes.
  entry(
    "2026-12-11_stock_item_status",
    () => import("./2026-12-11_stock_item_status.ts"),
  ),
  // The two locations of each move of a stock item.
  entry(
    "2026-12-12_stock_movement_locations",
    () => import("./2026-12-12_stock_movement_locations.ts"),
  ),
  // Ordered links between categories and groups.
  entry(
    "2026-12-13_category_groups",
    () => import("./2026-12-13_category_groups.ts"),
  ),
  // Many-to-many kit accessory links between stock items.
  entry(
    "2026-12-13_stock_item_accessories",
    () => import("./2026-12-13_stock_item_accessories.ts"),
  ),
  // Many-to-many links between stock items and the listings they fulfill.
  entry(
    "2026-12-14_stock_item_listings",
    () => import("./2026-12-14_stock_item_listings.ts"),
  ),
  // system_notes CHECK is built from NOTE_ENTITIES, so include stock records.
  entry(
    "2026-12-15_note_entities_stock",
    () => import("./2026-12-15_note_entities_stock.ts"),
  ),
  entry(
    "2026-12-16_image_delete_pending",
    () => import("./2026-12-16_image_delete_pending.ts"),
  ),
];
/* jscpd:ignore-end */
