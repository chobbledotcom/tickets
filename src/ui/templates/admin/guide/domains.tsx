// effects: pure
/**
 * Admin guide — Domains sections.
 */

import { compact } from "#fp";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import {
  ADMIN_FEATURES_BY_KEY,
  type AdminFeatureKey,
} from "#shared/admin-features.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import {
  SETTINGS_NAV_ENTRIES,
  type SettingsNavEntry,
} from "#shared/admin-surface/sections.ts";
import { adminDestination } from "#shared/admin-surface.ts";
import { formatBytes } from "#shared/format-units.ts";
import { ownNameOf } from "#shared/fp-records.ts";
import { MAX_IMAGE_SIZE } from "#shared/limits.ts";
import { CHOBBLE_TICKETS_COPY } from "#shared/promotion.ts";
import { sectionHeading } from "#templates/admin/guide/anchors.ts";
import {
  custom,
  faqWith,
  type GuideSection,
} from "#templates/admin/guide/components.tsx";

const isAdminFeature = ownNameOf<AdminFeatureKey>(ADMIN_FEATURES_BY_KEY);

/** Availability suffix for one settings page in the guide overview. */
const settingsAvailabilityNote = (
  entry: SettingsNavEntry,
  label: string,
): string => {
  const feature = adminDestination(entry.id).features?.[0];
  if (feature === undefined) return "";
  if (isAdminFeature(feature)) {
    return t("guide.available_settings.when_feature", { feature: label });
  }
  return t("guide.available_settings.when_host");
};

/** Settings overview derived from the settings navigation table. Guide link
 *  tokens let `renderGuideSections` keep disabled features as plain text. */
const AvailableSettingsAnswer = (): JSX.Element => (
  <>
    <Raw html={t("guide.available_settings.intro")} />
    <ul>
      {SETTINGS_NAV_ENTRIES.map((entry) => {
        const label = t(entry.labelKey);
        return (
          <li>
            {`[[${entry.id}|${label}]]`} —{" "}
            {t(entry.summaryKey).replace(/\.$/, "")}
            {settingsAvailabilityNote(entry, label)}
          </li>
        );
      })}
    </ul>
    <Raw html={t("guide.available_settings.outro")} />
  </>
);

/* jscpd:ignore-start -- static admin guide section data, not code */
export const domainsSections = (
  surface?: AdminSurfaceContext,
): GuideSection[] =>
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
    /* jscpd:ignore-end */
    {
      entries: [
        custom("available_settings", <AvailableSettingsAnswer />),
        faqWith("promote_chobble_tickets", CHOBBLE_TICKETS_COPY),
        faqWith("how_does_the_header_image_work", {
          maxSize: formatBytes(MAX_IMAGE_SIZE),
        }),
        "advanced_settings",
        custom("turn_reviews_on", <Raw html={t("reviews.guide_answer")} />),
        "what_are_redirects",
        "what_is_debug_page",
        "what_is_the_debug_footer",
      ],
      ...sectionHeading("settings"),
    },

    surface?.features.builder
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
