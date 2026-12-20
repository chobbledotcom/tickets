// effects: pure
/**
 * The admin navigation: which sections the sidebar shows, and which routes sit
 * under each one, in the order a reader sees them.
 *
 * A section names its routes by id. The route itself — its pattern, its role,
 * and any required site feature — is declared once in `areas.ts`. A link here
 * can never point somewhere its target refuses.
 */

import { map } from "#fp";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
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

const settingsLink = (
  id: AdminDestinationId,
  labelKey: string,
  summaryKey: string,
  options: Partial<Pick<AdminNavEntry, "children" | "visible">> = {},
): AdminNavEntry => navLink(id, labelKey, { ...options, summaryKey });

const section = (
  id: AdminDestinationId,
  labelKey: string,
  children: readonly AdminNavEntry[] = [],
  options: Partial<
    Pick<AdminSectionDef, "detail" | "landingFor" | "visible">
  > = {},
): AdminSectionDef => ({ children, id, labelKey, ...options });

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
  section("categories", "terms.categories", [addLink("categoryNew")]),
  section(
    "calendar",
    "nav.calendar",
    [navLink("deliveries", "nav.deliveries")],
    {
      // The run sheet is an agent's only page, so agents sign in to it instead
      // of the dashboard.
      landingFor: { agent: "deliveries" },
    },
  ),
  section("servicing", "nav.servicing", [addLink("servicingNew")]),
  section("attendees", "terms.attendees", [addLink("attendeeNew")]),
  section("invoices", "nav.invoices"),
  section("subscriptions", "nav.subscriptions"),
  section("users", "terms.users", [
    navLink("userNew", "nav.sub.invite"),
    ...navLinks([
      ["sessions", "nav.sub.sessions"],
      ["apiKeys", "nav.sub.api_keys"],
    ]),
  ]),
  section("groups", "terms.groups", [addLink("groupNew")], {
    detail: "group",
  }),
  section("images", "terms.images", [addLink("imageNew")], {
    // `/admin/images` renders a disabled notice instead of 404 when storage is
    // off, so its nav link hides separately from route gating.
    visible: (ctx) => ctx.features.storage,
  }),
  section("modifiers", "terms.modifiers", [addLink("modifierNew")]),
  section("ledger", "nav.ledger"),
  section("stockItems", "nav.warehouse", [
    navLink("stockItemNew", "stock.item.add.heading"),
    navLink("stockPools", "nav.warehouse.pools", {
      children: [navLink("stockPoolNew", "stock.pool.add.heading")],
    }),
    navLink("stockLocations", "nav.warehouse.locations", {
      children: [navLink("stockLocationNew", "stock.location.add.heading")],
    }),
    navLink("stockScanner", "stock.scanner.open_action"),
  ]),
  section(
    "site",
    "nav.site",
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
  section("builtSites", "nav.built_sites", [], { detail: "builtSite" }),
  // Flat alphabetical list of settings pages, with Advanced pinned at the end.
  /* jscpd:ignore-start -- declarative settings navigation list */
  section("settings", "nav.settings", [
    settingsLink(
      "settingsAccount",
      "nav.sub.account",
      "settings.summary.account",
    ),
    settingsLink(
      "settingsAppearance",
      "nav.sub.appearance",
      "settings.summary.appearance",
    ),
    settingsLink(
      "attributes",
      "nav.sub.attributes",
      "settings.summary.attributes",
      { children: [addLink("attributeNew")] },
    ),
    settingsLink("backup", "nav.sub.backups", "settings.summary.backups"),
    settingsLink(
      "settingsDomains",
      "nav.sub.domains",
      "settings.summary.domains",
    ),
    settingsLink("settingsEmails", "nav.sub.emails", "settings.summary.emails"),
    settingsLink("settingsEmbeds", "nav.sub.embeds", "settings.summary.embeds"),
    settingsLink(
      "externalSources",
      "nav.sub.external_sources",
      "settings.summary.external_sources",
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
    settingsLink("logistics", "terms.logistics", "settings.summary.logistics"),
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
      "questions",
      "nav.sub.questions",
      "settings.summary.questions",
      { children: [addLink("questionNew")] },
    ),
    settingsLink(
      "redirects",
      "nav.sub.redirects",
      "settings.summary.redirects",
      { children: [addLink("redirectNew")] },
    ),
    settingsLink("statuses", "nav.sub.statuses", "settings.summary.statuses"),
    settingsLink("settingsTerms", "nav.sub.terms", "settings.summary.terms"),
    settingsLink(
      "settingsWarehouse",
      "nav.warehouse",
      "settings.summary.warehouse",
    ),
    settingsLink(
      "settingsAdvanced",
      "nav.sub.advanced",
      "settings.summary.advanced",
    ),
  ]),
  /* jscpd:ignore-end */
  section("guide", "nav.guide", [navLink("support", "nav.support")]),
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
