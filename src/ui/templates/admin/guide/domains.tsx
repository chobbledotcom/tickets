// effects: pure
/**
 * Admin guide — Domains sections.
 */

import { compact } from "#fp";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { formatBytes } from "#shared/format-units.ts";
import { MAX_IMAGE_SIZE } from "#shared/limits.ts";
import { sectionHeading } from "#templates/admin/guide/anchors.ts";
import {
  custom,
  type GuideHostConfig,
  type GuideSection,
} from "#templates/admin/guide/components.tsx";

export const domainsSections = (hostConfig?: GuideHostConfig): GuideSection[] =>
  compact<GuideSection>([
    {
      entries: [
        "what_is_host_subdomain",
        "how_do_i_register_a_subdomain",
        "can_i_use_both_a_subdomain_and",
      ],
      ...sectionHeading("host-subdomain"),
    },
    {
      entries: [
        "what_is_a_domain_name",
        "where_do_i_buy_a_domain_name",
        "setup_custom_domain",
        "what_does_validation_do",
        "what_if_validation_fails",
        "which_domain_is_used_for_ticket_links",
      ],
      ...sectionHeading("custom-domain"),
    },
    {
      entries: [
        "available_settings",
        custom(
          "how_does_the_header_image_work",
          <>
            <p>
              Upload a logo or banner from <strong>Settings</strong> and it
              appears at the top of every page.
            </p>
            <p>
              When your booking form is shown inside another website, the image
              is hidden. That website already shows its own branding.
            </p>
            <p>
              You can use JPEG, PNG, or WebP pictures, up to{" "}
              {formatBytes(MAX_IMAGE_SIZE)} in size. Uploading a new image
              replaces the old one, and the <strong>Remove Image</strong> button
              clears it completely. The picture is stored scrambled, and each
              visitor's browser keeps a copy so it only downloads once.
            </p>
            <p>
              If the section is missing, your host has not turned on image
              storage. Ask them to set up a Bunny storage zone for your site.
            </p>
          </>,
        ),
        "advanced_settings",
        custom("turn_reviews_on", <Raw html={t("reviews.guide_answer")} />),
        "what_are_redirects",
        "what_is_debug_page",
        "what_is_the_debug_footer",
      ],
      ...sectionHeading("settings"),
    },

    hostConfig?.builderEnabled
      ? {
          entries: [
            "what_are_built_sites",
            "how_do_i_create_a_new_tickets",
            "what_do_i_need_before_building_a",
            "can_i_add_a_site_record_without",
            "what_happens_when_a_site_plan",
          ],
          ...sectionHeading("built-sites"),
        }
      : null,
  ]);
