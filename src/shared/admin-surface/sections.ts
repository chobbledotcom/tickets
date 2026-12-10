// effects: pure
/**
 * The admin navigation: which sections the sidebar shows, and which routes sit
 * under each one, in the order a reader sees them.
 *
 * A section names its routes by id. The route itself — its pattern and the
 * role that reaches it — is declared once in `areas.ts`. A link here can
 * never point somewhere its target refuses.
 */

import { map } from "#fp";
import type { AdminFeatureKey } from "#shared/admin-features.ts";
import {
  type AdminSurfaceContext,
  featureVisible,
} from "#shared/admin-surface/definitions.ts";
import type {
  AdminDestinationId,
  AdminRecordDestinationId,
} from "#shared/admin-surface/ids.ts";
import type { AdminLevel } from "#types";

export type AdminNavEntry = {
  readonly children: readonly AdminNavEntry[];
  readonly id: AdminDestinationId;
  readonly labelKey: string;
  readonly summaryKey?: string;
  readonly visible?: (ctx: AdminSurfaceContext) => boolean;
};

export interface AdminSectionDef extends AdminNavEntry {
  /** The page for one of this section's records, where a link from the list
   * and a redirect after a save both land. */
  readonly detail?: AdminRecordDestinationId;
  /** The route a named role lands on after sign-in, when that page is a nav
   * child of this section. The role must be able to open the route it names. */
  readonly landingFor?: Readonly<
    Partial<Record<AdminLevel, AdminDestinationId>>
  >;
}

const navLink = (
  id: AdminDestinationId,
  labelKey: string,
  options: Partial<
    Pick<AdminNavEntry, "children" | "summaryKey" | "visible">
  > = {},
): AdminNavEntry => ({ children: [], id, labelKey, ...options });

const navLinks = map(([id, labelKey]: readonly [AdminDestinationId, string]) =>
  navLink(id, labelKey),
);

const addLink = (id: AdminDestinationId): AdminNavEntry =>
  navLink(id, "nav.sub.add");

const featureLink = (
  id: AdminDestinationId,
  labelKey: string,
  feature: AdminFeatureKey,
): AdminNavEntry => navLink(id, labelKey, { visible: featureVisible(feature) });

const settingsLink = (
  id: AdminDestinationId,
  labelKey: string,
  summaryKey: string,
  options: Partial<Pick<AdminNavEntry, "children" | "visible">> = {},
): AdminNavEntry => navLink(id, labelKey, { ...options, summaryKey });

const settingsFeatureLink = (
  id: AdminDestinationId,
  labelKey: string,
  summaryKey: string,
  feature: AdminFeatureKey,
  add?: AdminDestinationId,
): AdminNavEntry =>
  settingsLink(id, labelKey, summaryKey, {
    ...(add === undefined ? {} : { children: [addLink(add)] }),
    visible: featureVisible(feature),
  });

const section = (
  id: AdminDestinationId,
  labelKey: string,
  children: readonly AdminNavEntry[] = [],
  options: Partial<
    Pick<AdminSectionDef, "detail" | "landingFor" | "visible">
  > = {},
): AdminSectionDef => ({ children, id, labelKey, ...options });

/** A section shown while one feature is on. */
const featureSection = (
  id: AdminDestinationId,
  labelKey: string,
  feature: AdminFeatureKey,
  more: readonly AdminNavEntry[] = [],
): AdminSectionDef =>
  section(id, labelKey, more, { visible: featureVisible(feature) });

/** Diagnostic pages linked at the foot of `/admin/settings`, outside the nav. */
export const SETTINGS_FOOTER_LINKS: readonly AdminNavEntry[] = [
  navLink("debug", "nav.sub.debug"),
  navLink("schemaAtlas", "nav.sub.schema"),
];

export const ADMIN_SECTIONS: readonly AdminSectionDef[] = [
  section("home", "nav.public.home"),
  section("doors", "nav.doors", [], {
    // Staff open a door from its listing or group page. The doors list is a
    // scanner login's whole job, so only that role sees it in the nav.
    visible: (ctx) => ctx.adminLevel === "scanner",
  }),
  section(
    "listings",
    "terms.listings",
    [addLink("listingNew"), navLink("catalogImport", "nav.sub.import")],
    { detail: "listing" },
  ),
  featureSection("categories", "terms.categories", "categories", [
    addLink("categoryNew"),
  ]),
  section(
    "calendar",
    "nav.calendar",
    [featureLink("deliveries", "nav.deliveries", "logistics")],
    {
      // The run sheet is an agent's only page, so agents sign in to it instead
      // of the dashboard.
      landingFor: { agent: "deliveries" },
    },
  ),
  featureSection("servicing", "nav.servicing", "servicing", [
    addLink("servicingNew"),
  ]),
  section("attendees", "terms.attendees", [addLink("attendeeNew")]),
  featureSection("invoices", "nav.invoices", "invoices"),
  featureSection("subscriptions", "nav.subscriptions", "subscriptions"),
  section("users", "terms.users", [
    navLink("userNew", "nav.sub.invite"),
    ...navLinks([["sessions", "nav.sub.sessions"]]),
    featureLink("apiKeys", "nav.sub.api_keys", "apiKeys"),
  ]),
  section("groups", "terms.groups", [addLink("groupNew")], {
    detail: "group",
  }),
  section("images", "terms.images", [addLink("imageNew")], {
    visible: (ctx) => ctx.storage,
  }),
  featureSection("modifiers", "terms.modifiers", "modifiers", [
    addLink("modifierNew"),
  ]),
  featureSection("ledger", "nav.ledger", "money"),
  featureSection(
    "stockItems",
    "nav.warehouse",
    "warehouse",
    navLinks([
      ["stockItems", "nav.warehouse.stock"],
      ["stockLocations", "nav.warehouse.locations"],
    ]),
  ),
  featureSection(
    "site",
    "nav.site",
    "site",
    navLinks([
      ["site", "site.sub_nav.homepage"],
      ["siteListings", "site.sub_nav.listings"],
      ["siteContact", "site.sub_nav.contact"],
      ["siteOrder", "site.sub_nav.order"],
      ["sitePages", "nav.site.pages"],
      ["news", "nav.site.news"],
      ["siteReviews", "nav.site.reviews"],
    ]),
  ),
  section("builtSites", "nav.built_sites", [], {
    detail: "builtSite",
    visible: (ctx) => ctx.builder,
  }),
  // Flat alphabetical list of settings pages, with Advanced pinned at the end.
  /* jscpd:ignore-start -- declarative settings navigation list */
  section("settings", "nav.settings", [
    settingsLink(
      "settingsAccount",
      "nav.sub.account",
      "settings.summary.account",
    ),
    settingsLink(
      "settingsAddressLookup",
      "nav.sub.address_lookup",
      "settings.summary.address_lookup",
    ),
    settingsLink(
      "settingsAppearance",
      "nav.sub.appearance",
      "settings.summary.appearance",
    ),
    settingsFeatureLink(
      "attributes",
      "nav.sub.attributes",
      "settings.summary.attributes",
      "attributes",
      "attributeNew",
    ),
    settingsLink("backup", "nav.sub.backups", "settings.summary.backups"),
    settingsLink("emails", "nav.sub.bulk_email", "settings.summary.bulk_email"),
    settingsLink(
      "settingsBusinessEmail",
      "nav.sub.business_email",
      "settings.summary.business_email",
    ),
    settingsLink(
      "settingsCalendarFeeds",
      "nav.sub.calendar_feeds",
      "settings.summary.calendar_feeds",
    ),
    settingsLink(
      "settingsDashboardType",
      "nav.sub.dashboard_type",
      "settings.summary.dashboard_type",
    ),
    settingsLink(
      "settingsDomains",
      "nav.sub.domains",
      "settings.summary.domains",
      { visible: (ctx) => ctx.domains },
    ),
    settingsLink(
      "settingsEmailTemplates",
      "nav.sub.email_templates",
      "settings.summary.email_templates",
    ),
    settingsLink("settingsEmbeds", "nav.sub.embeds", "settings.summary.embeds"),
    settingsFeatureLink(
      "externalSources",
      "nav.sub.external_sources",
      "settings.summary.external_sources",
      "externalSources",
    ),
    settingsLink(
      "settingsFeatures",
      "nav.sub.features",
      "settings.summary.features",
    ),
    settingsLink("holidays", "nav.sub.holidays", "settings.summary.holidays"),
    settingsLink(
      "listingDefaults",
      "nav.sub.listing_defaults",
      "settings.summary.listing_defaults",
    ),
    settingsFeatureLink(
      "logistics",
      "terms.logistics",
      "settings.summary.logistics",
      "logistics",
    ),
    settingsLink(
      "settingsPayment",
      "nav.sub.payment",
      "settings.summary.payment",
    ),
    settingsLink("privacy", "nav.sub.privacy", "settings.summary.privacy"),
    settingsLink(
      "settingsPromoteChobbleTickets",
      "nav.sub.promote",
      "settings.summary.promote",
    ),
    settingsLink(
      "settingsShowPublicApi",
      "nav.sub.public_api",
      "settings.summary.public_api",
    ),
    settingsFeatureLink(
      "questions",
      "nav.sub.questions",
      "settings.summary.questions",
      "questions",
      "questionNew",
    ),
    settingsLink(
      "redirects",
      "nav.sub.redirects",
      "settings.summary.redirects",
      {
        children: [addLink("redirectNew")],
      },
    ),
    settingsLink(
      "settingsSmsGateway",
      "nav.sub.sms_gateway",
      "settings.summary.sms_gateway",
    ),
    settingsLink("statuses", "nav.sub.statuses", "settings.summary.statuses"),
    settingsLink(
      "settingsTableColumns",
      "nav.sub.table_columns",
      "settings.summary.table_columns",
    ),
    settingsLink("settingsTerms", "nav.sub.terms", "settings.summary.terms"),
    settingsLink(
      "settingsAdvanced",
      "nav.sub.advanced",
      "settings.summary.advanced",
    ),
  ]),
  /* jscpd:ignore-end */
  section("guide", "nav.guide", [
    navLink("support", "nav.support", { visible: (ctx) => ctx.support }),
  ]),
];

/** The route and its ancestors, from the top link down. Unlinked routes have
 * no path. */
export const navPathOrNull = (
  id: string,
  entries: readonly AdminNavEntry[] = ADMIN_SECTIONS,
): readonly AdminNavEntry[] | null => {
  for (const entry of entries) {
    if (entry.id === id) return [entry];
    if (entry.children.length === 0) continue;
    // recursion-ignore: bounded by fixed admin navigation depth
    const path = navPathOrNull(id, entry.children);
    if (path !== null) return [entry, ...path];
  }
  return null;
};
