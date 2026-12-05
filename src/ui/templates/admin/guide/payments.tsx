// effects: pure
/**
 * Admin guide — Payments sections.
 */

import { t } from "#i18n";
import { formatCurrency } from "#shared/currency.ts";
import { durationWords } from "#shared/format-units.ts";
import { CHECKOUT_WINDOW_MINUTES } from "#shared/limits.ts";
import { sectionHeading } from "#templates/admin/guide/anchors.ts";
import {
  custom,
  faqSection,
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
      custom(
        "checkout_window",
        <>
          <p>
            An unpaid checkout can take payment for{" "}
            {durationWords(CHECKOUT_WINDOW_MINUTES * 60)} after it starts. After
            that time, the checkout is closed and the buyer must book again.
          </p>
          <p>
            Stripe and Square both close the checkout at the end of that time:
            the site closes a Square payment link itself, and Stripe closes its
            checkout page. A SumUp checkout always closes after 30 minutes.
          </p>
          <p>
            Answers typed at checkout stay locked with the order until the site
            records the payment or clears the old checkout.
          </p>
        </>,
      ),
      "how_refunds_work",
      custom(
        "what_is_booking_fee",
        <>
          <p>
            The booking fee is an extra percentage you can add to ticket prices
            at checkout. For example, a 2% booking fee on a{" "}
            {formatCurrency(1000)} ticket means the attendee pays{" "}
            {formatCurrency(1020)} in total.
          </p>
          <p>
            Set it in <a href="/admin/settings">Settings</a> under{" "}
            <strong>Booking Fee</strong>. The section appears only when a
            payment company is set up. Enter a percentage from 0 to 10. Set it
            to 0 or leave it blank to switch the fee off. The fee is added
            automatically at checkout.
          </p>
        </>,
      ),
    ],
    titleKey: "payments",
  },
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
      custom(
        "booking_duration_field",
        <>
          <p>
            For daily listings,{" "}
            <strong>{t("fields.listing.duration_days")}</strong> sets how many
            days in a row one booking covers — handy for multi-night stays or
            multi-day passes. Leave it at 1 for a normal single-day booking, or
            set it up to {MAX_DURATION_DAYS} days. The attendee picks a start
            date, and their booking runs that many days from it.
          </p>
          <p>
            Every day the booking covers must have room, or the booking cannot
            be made. On the ticket and in the attendee table, the booking shows
            as a date range instead of a single day. The field appears only on
            daily listings.
          </p>
          <p>
            If you change the duration on a listing that already has bookings,
            every existing booking's date range is worked out again. The site
            warns you before saving, because it can change how many places are
            left on each day.
          </p>
        </>,
      ),
      "what_are_holidays",
    ],
    ...sectionHeading("holidays"),
  },
];
