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
import {
  type SettingsGroupKey,
  settingsGroupMenuLabelKey,
  settingsThemeHref,
} from "#shared/admin-surface/settings-groups.ts";
import type { AdminLevel } from "#types";

export type AdminNavEntry = {
  readonly children: readonly AdminNavEntry[];
  readonly group?: SettingsGroupKey;
  /** A heading link starts a block of settings links. */
  readonly heading?: true;
  /** A link to a page outside the declared destinations, such as a theme
   *  page that uses a query parameter. */
  readonly href?: string;
  /** A page that shows as a settings tab but not as a sidebar link. */
  readonly hidden?: true;
  readonly id: AdminDestinationId;
  readonly labelKey: string;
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
    Pick<
      AdminNavEntry,
      "children" | "group" | "heading" | "hidden" | "href" | "visible"
    >
  > = {},
): AdminNavEntry => ({ children: [], id, labelKey, ...options });

const navLinks = map(([id, labelKey]: readonly [AdminDestinationId, string]) =>
  navLink(id, labelKey),
);

const addLink = (id: AdminDestinationId): AdminNavEntry =>
  navLink(id, "nav.sub.add");

/** A settings page that shows as a tab, never as a sidebar link. */
const tabLink = (id: AdminDestinationId, labelKey: string): AdminNavEntry =>
  navLink(id, labelKey, { hidden: true });

const collectionLink = (
  id: AdminDestinationId,
  labelKey: string,
  add: AdminDestinationId,
  feature?: AdminFeatureKey,
): AdminNavEntry =>
  navLink(id, labelKey, {
    children: [addLink(add)],
    ...(feature === undefined ? {} : { visible: featureVisible(feature) }),
  });

const featureLink = (
  id: AdminDestinationId,
  labelKey: string,
  feature: AdminFeatureKey,
): AdminNavEntry => navLink(id, labelKey, { visible: featureVisible(feature) });

/** Each link takes the theme of its group. */
const groupedLinks = (
  group: SettingsGroupKey,
  entries: readonly AdminNavEntry[],
): AdminNavEntry[] => entries.map((entry) => ({ ...entry, group }));

/** The heading that opens one theme's page. */
const themeLink = (group: SettingsGroupKey): AdminNavEntry =>
  navLink("settings", settingsGroupMenuLabelKey(group), {
    heading: true,
    href: settingsThemeHref(group),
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
  section("settings", "nav.settings", [
    themeLink("offerings"),
    ...groupedLinks("offerings", [
      tabLink("listingDefaults", "nav.sub.listing_defaults"),
      tabLink("statuses", "nav.sub.statuses"),
      collectionLink(
        "attributes",
        "nav.sub.attributes",
        "attributeNew",
        "attributes",
      ),
      collectionLink(
        "questions",
        "nav.sub.questions",
        "questionNew",
        "questions",
      ),
    ]),
    themeLink("money"),
    themeLink("messages"),
    ...groupedLinks("messages", [tabLink("emails", "nav.sub.bulk_email")]),
    themeLink("bookings"),
    ...groupedLinks("bookings", [tabLink("holidays", "nav.sub.holidays")]),
    themeLink("look"),
    themeLink("address"),
    themeLink("admin"),
    themeLink("care"),
    ...groupedLinks("care", [
      tabLink("privacy", "nav.sub.privacy"),
      featureLink(
        "externalSources",
        "nav.sub.external_sources",
        "externalSources",
      ),
      tabLink("backup", "nav.sub.backups"),
      tabLink("debug", "nav.sub.debug"),
      tabLink("schemaAtlas", "nav.sub.schema"),
    ]),
  ]),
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
