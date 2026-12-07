// effects: pure
/**
 * Admin guide — Payments sections.
 */

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { formatCurrency } from "#shared/currency.ts";
import { durationWords } from "#shared/format-units.ts";
import { CHECKOUT_WINDOW_MINUTES } from "#shared/limits.ts";
import { sectionHeading } from "#templates/admin/guide/anchors.ts";
import {
  faqSection,
  faqWith,
  type GuideSection,
} from "#templates/admin/guide/components.tsx";
import { MAX_DURATION_DAYS } from "#types";

export const paymentsSections = (): GuideSection[] => [
  {
    entries: [
      "supported_payment_providers",
      "recommended_payment_provider",
      "paid_ticket_booking_flow",
      "why_don_t_we_hold_places_during",
      "listing_sells_out_while_paying",
      "paid_but_no_booking",
      faqWith("checkout_window", {
        window: durationWords(CHECKOUT_WINDOW_MINUTES * 60),
      }),
      "how_refunds_work",
      faqWith("what_is_booking_fee", {
        basePrice: formatCurrency(1000),
        totalPrice: formatCurrency(1020),
      }),
    ],
    titleKey: "payments",
  },
  /* jscpd:ignore-start -- static admin guide section data, not code */
  {
    entries: [
      "find_stripe_secret_key",
      "stripe_webhook_setup",
      "create_square_application",
      "find_square_access_token",
      "find_square_location_id",
      "setup_square_webhook",
      "how_do_i_set_up_sumup",
      "stripe_test_vs_live_keys",
      "test_or_live_credentials",
    ],
    ...sectionHeading("payment-setup"),
  },
  {
    entries: [
      "automatic_refunds",
      "refund_individual_attendee",
      "refund_all_attendees",
      "partial_refunds",
      "is_the_booking_fee_refunded_too",
      "attendee_after_refund",
      "refund_free_listing",
      "refund_fails",
      "refund_same_attendee_twice",
    ],
    ...sectionHeading("refunds"),
  },
  {
    entries: [
      "what_is_the_money_ledger",
      "ledger_accounts_explained",
      "ledger_entry_kinds",
      "ledger_manual_entries",
    ],
    ...sectionHeading("ledger"),
  },
  /* jscpd:ignore-end */
  {
    entries: [
      "invoices_how_they_work",
      "invoices_turning_on",
      "invoices_without_email",
    ],
    ...sectionHeading("invoices"),
  },
  faqSection("subscriptions", [
    "subscriptions_selling",
    "subscriptions_page",
    "subscriptions_cancelling",
    "subscriptions_still_charging",
  ]),
  {
    entries: [
      "how_daily_listings_work",
      "what_are_bookable_days",
      faqWith("booking_duration_field", {
        fieldName: escapeHtml(t("fields.listing.duration_days")),
        maxDays: MAX_DURATION_DAYS,
      }),
      "what_are_holidays",
    ],
    ...sectionHeading("holidays"),
  },
];
