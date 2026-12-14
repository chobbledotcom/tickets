// effects: pure
/**
 * What each admin area shows of itself on a page: the nav section it sits in
 * and the guide section that explains it. A page names its route. The nav
 * highlight and the guide link then come from the route's area, so a page
 * never types either one.
 */

import type {
  AdminAreaId,
  AdminDestinationId,
} from "#shared/admin-surface/ids.ts";
import {
  type AdminNavEntry,
  navPathOrNull,
} from "#shared/admin-surface/sections.ts";
import {
  adminDestination,
  adminDestinationAtOrNull,
  adminPattern,
} from "#shared/admin-surface.ts";
import type { GuideSectionId } from "#templates/admin/guide/anchors.ts";

/**
 * What the admin nav marks for a page. A plain route string means the page IS
 * that route. The nav then opens the section sub-nav, if the route is a
 * landing route or a sub-nav item. `{ section }` means the page lives WITHIN
 * a section. It lights the section and shows no sub-nav, so a detail page
 * does not open the "Add" link of the landing route.
 */
export type NavActive = string | { readonly section: string };

/** The face of one area. `section` is the landing route of the nav section the
 * area's pages sit in, or null when the nav marks nothing for them. `guide` is
 * the guide section that a page of the area links to, or null when the area
 * has none or its pages name their own. */
type AreaFace = {
  readonly guide: GuideSectionId | null;
  readonly section: AdminDestinationId | null;
};

/* jscpd:ignore-start -- static data, not code */
export const AREA_FACE = {
  apiKeys: { guide: "api", section: "users" },
  attendeeNotes: { guide: null, section: "attendees" },
  attendeeRefunds: { guide: null, section: "attendees" },
  attendees: { guide: "attendees", section: "attendees" },
  attributes: { guide: "listings", section: "settings" },
  auth: { guide: null, section: null },
  backup: { guide: "backups", section: "settings" },
  builder: { guide: "built-sites", section: "settings" },
  builtSites: { guide: "built-sites", section: "builtSites" },
  bulkEmail: { guide: "bulk-email", section: "settings" },
  calendar: { guide: "calendar", section: "calendar" },
  catalogTransfer: { guide: "import-export", section: "listings" },
  categories: { guide: "categories", section: "categories" },
  contactHistory: { guide: null, section: "attendees" },
  dashboard: { guide: null, section: null },
  debug: { guide: "settings", section: "settings" },
  deliveries: { guide: "logistics", section: "calendar" },
  externalSources: { guide: "external-sources", section: "settings" },
  groupActions: { guide: null, section: "groups" },
  groups: { guide: "packages", section: "groups" },
  // The formatting help page marks nothing in the nav.
  guide: { guide: null, section: null },
  holidays: { guide: "holidays", section: "settings" },
  images: { guide: "images", section: "images" },
  invoices: { guide: "invoices", section: "invoices" },
  ledger: { guide: "ledger", section: "ledger" },
  listingQr: { guide: null, section: "listings" },
  listings: { guide: null, section: "listings" },
  markdownPreview: { guide: null, section: null },
  migrate: { guide: null, section: null },
  modifiers: { guide: "modifiers", section: "modifiers" },
  news: { guide: "public-site", section: "site" },
  privacy: { guide: "data-privacy", section: "settings" },
  questions: { guide: "questions", section: "settings" },
  redirects: { guide: "settings", section: "settings" },
  scanner: { guide: "checkin", section: null },
  schemaAtlas: { guide: "settings", section: "settings" },
  servicing: { guide: "servicing", section: "servicing" },
  sessions: { guide: "login", section: "users" },
  settings: { guide: "settings", section: "settings" },
  settingsLogistics: { guide: "logistics", section: "settings" },
  settingsStatuses: { guide: "attendee-statuses", section: "settings" },
  site: { guide: "public-site", section: "site" },
  sitePages: { guide: "public-site", section: "site" },
  siteReviews: { guide: "settings", section: "site" },
  sms: { guide: "sms", section: "home" },
  stockForecast: { guide: "warehouse", section: "stockItems" },
  stockItems: { guide: "warehouse", section: "stockItems" },
  stockLabels: { guide: "warehouse", section: "stockItems" },
  stockLocations: { guide: "warehouse", section: "stockItems" },
  stockPools: { guide: "warehouse", section: "stockItems" },
  stockScanner: { guide: "warehouse", section: "stockItems" },
  subscriptions: { guide: "subscriptions", section: "subscriptions" },
  support: { guide: "support", section: "guide" },
  update: { guide: "software-updates", section: null },
  users: { guide: "user-classes", section: "users" },
} as const satisfies Record<AdminAreaId, AreaFace>;
/* jscpd:ignore-end */

/** The face of the area that declares one route. */
const faceOf = (id: AdminDestinationId): AreaFace =>
  AREA_FACE[adminDestination(id).area as AdminAreaId];

/** The nav path for an exact route pattern, or null for an unlinked route. */
export const navPathAtOrNull = (
  path: string,
): readonly AdminNavEntry[] | null => {
  const destination = adminDestinationAtOrNull(path);
  return destination?.pattern === path ? navPathOrNull(destination.id) : null;
};

/** The route that the nav links at this path, or null when it links none. A
 * create page asks this: it marks itself when the nav links it, and marks the
 * list of its record when it does not. */
export const navEntryAtOrNull = (path: string): AdminDestinationId | null =>
  navPathAtOrNull(path)?.at(-1)?.id ?? null;

/**
 * What the nav marks for a page on this route. A route that the nav links
 * marks itself. Any other route sits within the section of its area, and a
 * route of an area with no section marks nothing.
 */
export const navActiveOf = (id: AdminDestinationId): NavActive => {
  const { section } = faceOf(id);
  return navPathOrNull(id) !== null || section === null
    ? adminPattern(id)
    : { section: adminPattern(section) };
};

/** The guide section that a page on this route links to. The route's area
 * must have one. */
export const guideOf = (id: AdminDestinationId): GuideSectionId => {
  const { guide } = faceOf(id);
  if (guide === null) {
    throw new Error(
      `Admin route "${id}" is in an area that has no guide section`,
    );
  }
  return guide;
};
