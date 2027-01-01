import { ADMIN_API_MESSAGE_GROUPS } from "#locales/groups.ts";
import { GUIDE_MESSAGE_GROUPS } from "#locales/manifest.ts";
import type { MessageGroup } from "#locales/message-groups.generated.ts";
import type { AdminAreaId } from "#shared/admin-surface/ids.ts";
import { bindFirst } from "#shared/fp/bind.ts";
import { requireValue } from "#shared/required-value.ts";

type HandlerMap = Record<string, (...args: never[]) => unknown>;

/** One admin area's lazy routes and message ownership. */
export type AdminAreaLoader = {
  load: () => Promise<HandlerMap>;
  messageGroupsFor: (segment: string) => readonly MessageGroup[];
};

const sameMessageGroups =
  (messageGroups: readonly MessageGroup[]) =>
  (_segment: string): readonly MessageGroup[] =>
    messageGroups;

/** The groups `groups` declares for `segment`, failing loudly on a segment
 * nobody declared. */
const messageGroupsOf = (
  groups: Readonly<Record<string, readonly MessageGroup[]>>,
  segment: string,
): readonly MessageGroup[] =>
  requireValue(
    Object.hasOwn(groups, segment) ? groups[segment] : undefined,
    `No message groups declared for admin segment "${segment}"`,
  );

const messageGroupsBySegment = bindFirst(messageGroupsOf);

/** Declare an area without importing its routes until that area is requested. */
const area = <M extends { adminHandlers: HandlerMap }>(
  load: () => Promise<M>,
  messageGroups: readonly MessageGroup[] = [],
): AdminAreaLoader => ({
  load: async () => (await load()).adminHandlers,
  messageGroupsFor: sameMessageGroups(messageGroups),
});

const guideMessageGroups = messageGroupsBySegment({
  formatting: ["guide-formatting"],
  // "settings" is here because the email-templates section renders the
  // variable reference the settings form also shows.
  guide: [
    "attendees",
    "builder",
    "listings-table",
    "reviews",
    "settings",
    ...GUIDE_MESSAGE_GROUPS,
  ],
});

// Import specifiers stay literal so esbuild can bundle every target.
/* jscpd:ignore-start -- static admin area loader registry, not code */
export const ADMIN_AREA_LOADERS: Record<AdminAreaId, AdminAreaLoader> = {
  apiKeys: area(
    () => import("#features/api-keys/admin-routes.ts"),
    [...ADMIN_API_MESSAGE_GROUPS, "users"],
  ),
  attendeeNotes: area(
    () => import("#features/attendees/notes.ts"),
    [
      "address-lookup",
      "attendees",
      "entity-pages",
      "ledger",
      "logistics",
      "notes",
      "validation",
    ],
  ),
  attendeeRefunds: area(
    () => import("#features/refunds/admin-routes.ts"),
    ["attendees", "entity-pages", "ledger", "payment", "validation"],
  ),
  attendees: area(
    () => import("#features/attendees/admin-routes.ts"),
    [
      "address-lookup",
      "attendees",
      "capacity",
      "csv",
      "date-picker",
      "detail-rows",
      "entity-pages",
      "invoices",
      "ledger",
      "listing-qr",
      "listings-table",
      "logistics",
      "modifiers",
      "notes",
      "payment",
      "questions",
      "statuses",
      "stock",
      "tickets",
      "validation",
    ],
  ),
  attributes: area(
    () => import("#features/attributes/admin-routes.ts"),
    ["attributes", "entity-pages", "validation"],
  ),
  auth: area(
    () => import("#features/admin-auth/admin-routes.ts"),
    ["login", "users", "validation"],
  ),
  backup: area(
    () => import("#features/backups/admin-routes.ts"),
    ["backup", "validation"],
  ),
  bookingOptions: area(() => import("#features/admin/booking-options.ts")),
  builder: area(
    () => import("#features/builder/admin-routes.ts"),
    ["builder", "built-sites", "validation"],
  ),
  builtSites: area(
    () => import("#features/built-sites/admin-routes.ts"),
    ["builder", "built-sites", "entity-pages", "validation"],
  ),
  bulkEmail: area(
    () => import("#features/bulk-email/admin-routes.ts"),
    ["attendees", "bulk-email", "settings", "validation"],
  ),
  calendar: area(
    () => import("#features/calendar/admin-routes.ts"),
    [
      "attendees",
      "availability",
      "calendar",
      "capacity",
      "csv",
      "date-picker",
      "detail-rows",
    ],
  ),
  catalogTransfer: area(
    () => import("#features/catalog-transfer/admin-routes.ts"),
    // An import runs the same listing and group validators the admin forms do,
    // so it needs their refusal messages too.
    ["catalog-transfer", "groups", "listings-table", "validation"],
  ),
  categories: area(
    () => import("#features/categories/admin-routes.ts"),
    ["categories", "entity-pages", "listings-table", "validation"],
  ),
  contactHistory: area(
    () => import("#features/contact-history/admin-routes.ts"),
    ["attendees", "detail-rows", "entity-pages", "privacy"],
  ),
  dashboard: area(
    () => import("#features/dashboard/admin-routes.ts"),
    [
      "attendees",
      "attributes",
      "availability",
      "capacity",
      "dashboard",
      "holidays",
      "login",
      "listings-table",
      "servicing",
    ],
  ),
  debug: area(
    () => import("#features/debug/admin-routes.ts"),
    ["debug", "settings"],
  ),
  deliveries: area(
    () => import("#features/deliveries/admin-routes.ts"),
    [
      "attendees",
      "capacity",
      "date-picker",
      "deliveries",
      "logistics",
      "stock",
    ],
  ),
  externalSources: area(
    () => import("#features/external-sources/admin-routes.ts"),
    ["features"],
  ),
  groupActions: area(
    () => import("#features/groups/actions.ts"),
    ["group-actions", "groups", "listings-table", "validation"],
  ),
  groups: area(
    () => import("#features/groups/admin-routes.ts"),
    [
      "attendees",
      "capacity",
      "detail-rows",
      "entity-pages",
      "group-actions",
      "groups",
      "images",
      "listings-table",
      "modifiers",
      "notes",
      "questions",
      "validation",
    ],
  ),
  guide: {
    load: async () =>
      (await import("#features/guide/admin-routes.ts")).adminHandlers,
    messageGroupsFor: guideMessageGroups,
  },
  holidays: area(
    () => import("#features/holidays/admin-routes.ts"),
    ["entity-pages", "holidays", "validation"],
  ),
  images: area(
    () => import("#features/images/admin-routes.ts"),
    ["entity-pages", "features", "images", "validation"],
  ),
  invoices: area(
    () => import("#features/invoices/admin-routes.ts"),
    ["invoices", "validation"],
  ),
  ledger: area(
    () => import("#features/ledger/admin-routes.ts"),
    [
      "attendees",
      "date-picker",
      "entity-pages",
      "ledger",
      "listings-table",
      "modifiers",
      "servicing",
      "validation",
    ],
  ),
  listingQr: area(
    () => import("#features/listings/qr-routes.ts"),
    ["listing-qr", "listings-table", "tickets"],
  ),
  listings: area(
    () => import("#features/listings/admin-routes.ts"),
    [
      "attendees",
      "attributes",
      "availability",
      "built-sites",
      "capacity",
      "categories",
      "csv",
      "date-picker",
      "deliveries",
      "detail-rows",
      "entity-pages",
      "groups",
      "images",
      "listing-defaults",
      "listing-qr",
      "listings-table",
      "logistics",
      "modifiers",
      "notes",
      "questions",
      "servicing",
      "stock",
      "tickets",
      "validation",
    ],
  ),
  markdownPreview: area(
    () => import("#features/markdown-preview/admin-routes.ts"),
  ),
  migrate: area(() => import("#features/migrate/admin-routes.ts"), ["migrate"]),
  modifiers: area(
    () => import("#features/modifiers/admin-routes.ts"),
    [
      "date-picker",
      "entity-pages",
      "groups",
      "ledger",
      "listings-table",
      "modifiers",
      "validation",
    ],
  ),
  news: area(
    () => import("#features/news/admin-routes.ts"),
    ["entity-pages", "images", "news", "validation"],
  ),
  privacy: area(
    () => import("#features/privacy/admin-routes.ts"),
    ["attendees", "privacy", "validation"],
  ),
  questions: area(
    () => import("#features/questions/admin-routes.ts"),
    ["entity-pages", "modifiers", "notes", "questions", "validation"],
  ),
  redirects: area(
    () => import("#features/redirects/admin-routes.ts"),
    ["entity-pages", "redirects", "validation"],
  ),
  // The scanner serves three segments: the doors list, the listing page's
  // scanner, and the group page's. The group scanner page also reads the
  // group-field copy, while the doors list and the listing scanner never need
  // it.
  scanner: {
    load: async () =>
      (await import("#features/scanner/admin-routes.ts")).adminHandlers,
    messageGroupsFor: messageGroupsBySegment({
      groups: ["check-in", "groups"],
      listing: ["attendees", "check-in", "listing-qr"],
      scanner: ["check-in", "stock"],
    }),
  },
  schemaAtlas: area(
    () => import("#features/system-map/admin-routes.ts"),
    ["schema-atlas", "settings"],
  ),
  servicing: area(
    () => import("#features/servicing/admin-routes.ts"),
    ["listings-table", "logistics", "servicing", "validation"],
  ),
  sessions: area(() => import("#features/sessions/admin-routes.ts"), ["users"]),
  settings: area(
    () => import("#features/settings/admin-routes.ts"),
    [
      "address-lookup",
      "attendees",
      "calendar",
      "features",
      "images",
      "listing-defaults",
      "listings-table",
      "login",
      "logistics",
      "payment",
      "settings",
      "setup",
      "sms",
      "tickets",
      "users",
      "validation",
    ],
  ),
  settingsLogistics: area(
    () => import("#features/logistics/admin-routes.ts"),
    ["entity-pages", "logistics", "settings", "users", "validation"],
  ),
  settingsStatuses: area(
    () => import("#features/statuses/admin-routes.ts"),
    ["entity-pages", "settings", "statuses", "validation"],
  ),
  site: area(
    () => import("#features/site/admin-routes.ts"),
    ["images", "site", "validation"],
  ),
  sitePages: area(
    () => import("#features/site-pages/admin-routes.ts"),
    ["entity-pages", "images", "site-pages", "validation"],
  ),
  siteReviews: area(
    () => import("#features/reviews/admin-routes.ts"),
    ["reviews", "site", "validation"],
  ),
  sms: area(
    () => import("#features/sms/admin-routes.ts"),
    ["attendees", "sms", "validation"],
  ),
  stockItems: area(
    () => import("#features/stock/items-routes.ts"),
    ["attributes", "entity-pages", "images", "notes", "stock", "validation"],
  ),
  stockLabels: area(
    () => import("#features/stock/labels-routes.ts"),
    ["stock"],
  ),
  stockLocations: area(
    () => import("#features/stock/locations-routes.ts"),
    ["attributes", "entity-pages", "images", "notes", "stock", "validation"],
  ),
  stockPools: area(
    () => import("#features/stock/pools-routes.ts"),
    ["entity-pages", "stock", "validation"],
  ),
  stockScanner: area(
    () => import("#features/stock/scanner-routes.ts"),
    ["stock"],
  ),
  subscriptions: area(
    () => import("#features/subscriptions/admin-routes.ts"),
    ["subscriptions"],
  ),
  support: area(
    () => import("#features/support/admin-routes.ts"),
    ["contact", "support", "validation"],
  ),
  users: area(
    () => import("#features/users/admin-routes.ts"),
    ["deliveries", "entity-pages", "login", "users", "validation"],
  ),
};
/* jscpd:ignore-end */
