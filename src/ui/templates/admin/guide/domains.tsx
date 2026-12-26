// effects: pure
/**
 * Admin guide — Domains sections.
 */

import { compact } from "#fp";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminEntryAllowed } from "#shared/admin-pages.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import {
  SETTINGS_NAV_ENTRIES,
  type SettingsNavEntry,
} from "#shared/admin-surface/sections.ts";
import {
  adminDestination,
  adminDestinationAllowed,
} from "#shared/admin-surface.ts";
import { formatBytes } from "#shared/format-units.ts";
import { MAX_IMAGE_SIZE } from "#shared/limits.ts";
import { CHOBBLE_TICKETS_COPY } from "#shared/promotion.ts";
import { sectionHeading } from "#templates/admin/guide/anchors.ts";
import {
  custom,
  faqWith,
  type GuideHostConfig,
  type GuideSection,
} from "#templates/admin/guide/components.tsx";

const destinationLink = (
  id: AdminDestinationId,
  label: string,
  ctx?: AdminSurfaceContext,
): string => {
  const allowed =
    ctx === undefined ||
    adminDestinationAllowed(id, ctx.adminLevel, ctx.isReadOnly);
  return allowed
    ? `<a href="${adminDestination(id).pattern}">${escapeHtml(label)}</a>`
    : escapeHtml(label);
};

const availabilityNote = (entry: SettingsNavEntry, label: string): string => {
  if (entry.availableWhen === undefined) return "";
  return entry.availableWhen === "host"
    ? t("guide.available_settings.when_host")
    : t("guide.available_settings.when_feature", { feature: label });
};

const AvailableSettingsAnswer = ({
  ctx,
}: {
  ctx: AdminSurfaceContext | undefined;
}): JSX.Element => {
  const settingsLink = destinationLink("settings", t("nav.settings"), ctx);
  return (
    <>
      <Raw
        html={t("guide.available_settings.intro", {
          settings: settingsLink,
        })}
      />
      <ul>
        {SETTINGS_NAV_ENTRIES.map((entry) => {
          const label = t(entry.labelKey);
          const summary = t(entry.summaryKey).replace(/\.$/, "");
          const allowed = ctx === undefined || adminEntryAllowed(entry, ctx);
          return (
            <li>
              {allowed ? (
                <a href={adminDestination(entry.id).pattern}>{label}</a>
              ) : (
                label
              )}{" "}
              — {summary}
              {availabilityNote(entry, label)}
            </li>
          );
        })}
      </ul>
      <Raw
        html={t("guide.available_settings.outro", {
          debug: destinationLink("debug", t("nav.sub.debug"), ctx),
          schemaAtlas: destinationLink("schemaAtlas", t("nav.sub.schema"), ctx),
          settings: settingsLink,
        })}
      />
    </>
  );
};

/* jscpd:ignore-start -- static admin guide section data, not code */
export const domainsSections = (
  hostConfig?: GuideHostConfig,
  ctx?: AdminSurfaceContext,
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
        custom("available_settings", <AvailableSettingsAnswer ctx={ctx} />),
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
