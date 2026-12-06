// effects: pure
/**
 * Admin guide — Listings sections.
 */

import { formatCurrency } from "#shared/currency.ts";
import { formatBytes } from "#shared/format-units.ts";
import { MAX_ATTACHMENT_SIZE } from "#shared/limits.ts";
import { sectionHeading } from "#templates/admin/guide/anchors.ts";
import {
  custom,
  type GuideSection,
} from "#templates/admin/guide/components.tsx";

/** The markdown text-formatting help section. Exported so the standalone
 * `/admin/formatting` help page renders the same content as the guide's Text
 * Formatting section. Content roles can reach that page, including editors
 * who cannot open the staff-only full guide. */
export const textFormattingSection: GuideSection = {
  entries: [
    "fields_support_formatting",
    "what_formatting_can_i_use",
    "how_does_the_visual_editor_work",
    "insert_image_in_text",
    "preview_text_in_a_window",
  ],
  ...sectionHeading("text-formatting"),
};

export const listingsSections = (): GuideSection[] => [
  {
    entries: [
      "watch_guide_video",
      "standard_vs_daily_listings",
      "what_are_groups",
      "listing_in_multiple_groups",
      "what_are_add_ons",
      "bookable_alone",
      "what_are_listing_defaults",
      "listing_page_tabs",
      "listing_date_and_location",
      "max_tickets_per_purchase",
      custom(
        "allow_pay_more",
        <p>
          When switched on, attendees can choose their own price instead of
          paying a fixed amount. The ticket price becomes the minimum. You can
          set a maximum with the "Maximum Price" field — it must be at least{" "}
          {formatCurrency(100)} more than the ticket price. If the ticket price
          is zero, the listing becomes pay-what-you-want: attendees can enter
          any amount up to the maximum, or nothing.
        </p>,
      ),
      "what_is_purchase_only_mode",
      "registration_deadlines",
      "embed_booking_form",
      "manually_add_attendee",
      "custom_redirect_after_booking",
      "add_listing_image",
      custom(
        "add_file_attachment",
        <>
          <p>
            When you create or edit a listing, use the attachment upload field
            to attach a file. Any type works — PDFs, Word documents,
            spreadsheets, pictures, audio, video, zip folders. The largest size
            is {formatBytes(MAX_ATTACHMENT_SIZE)}.
          </p>
          <p>
            Attendees see a download link on their ticket page. The link is
            unique to each attendee and expires after a short time. Each visit
            to the ticket page gives them a fresh link.
          </p>
          <p>
            To remove an attachment, open the listing and click{" "}
            <strong>Delete</strong> next to the file name.
          </p>
        </>,
      ),
      "listing_qr_code",
      "duplicate_listing",
      "deactivate_listing",
      "non_transferable_tickets",
      "edit_attendee",
      "how_do_i_add_an_attendee_to",
      "how_do_i_remove_an_attendee_from",
      "how_do_i_delete_an_attendee",
      "how_do_i_merge_duplicate_attendees",
      "how_do_i_resend_a_confirmation_email",
      "add_terms_and_conditions",
    ],
    ...sectionHeading("listings"),
  },
  {
    entries: [
      "sell_time_slots",
      "one_item_for_many_slots",
      "sell_now_for_a_later_season",
      "adult_and_child_prices",
    ],
    ...sectionHeading("time-slots"),
  },
  {
    entries: [
      "group_vs_package",
      "sell_group_as_package",
      "package_member_pricing",
      "hide_package_listings",
      "package_capacity",
    ],
    ...sectionHeading("packages"),
  },
  {
    entries: [
      "what_are_modifiers",
      "how_modifier_values_work",
      "modifier_value_precision",
    ],
    ...sectionHeading("modifiers"),
  },
  {
    entries: [
      "what_are_custom_booking_questions",
      "create_question",
      "question_descriptions",
      "add_question_to_listing",
      "share_questions_between_listings",
      "where_to_see_answers",
    ],
    ...sectionHeading("questions"),
  },
  {
    entries: ["combine_multiple_listings", "facebook_403_error"],
    titleKey: "public_links",
  },
  {
    entries: [
      "what_is_public_site",
      "hide_listing_from_public_list",
      "edit_homepage_and_contact",
      "change_book_now_button_text",
      "what_are_site_pages",
      "build_site_page",
      "news_posts",
    ],
    ...sectionHeading("public-site"),
  },
  textFormattingSection,
];
