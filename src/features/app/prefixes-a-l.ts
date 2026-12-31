/**
 * The alphabetical first half of the app prefix registry: the home page
 * through `join`. See `prefixes.ts` for what a declaration means, and join a
 * new prefix to the half its name sorts into.
 */

import { CONFIG_KEYS } from "#db/settings.ts";
import { defineRoutes } from "#features/http/router.ts";
import {
  ADMIN_SHELL_MESSAGE_GROUPS,
  JOIN_MESSAGE_GROUPS,
  PUBLIC_LISTINGS_MESSAGE_GROUPS,
  publicMessageGroups,
} from "#locales/groups.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { EMAIL_SETTINGS } from "#shared/settings/registry.ts";
import type { PrefixSpec } from "./prefix-fold.ts";
import {
  apiPrefixHandler,
  customCssPrefixHandler,
  feedRoutes,
  getPostRoute,
  legacyEventsRedirectHandler,
  publicPageRoute,
  publicSiteGetRoute,
  requirePublicSiteGet,
  routeFromModule,
  routerFromModule,
  ticketRoutes,
} from "./prefix-handlers.ts";
import {
  ADMIN_SETTINGS,
  ALL_SNAPSHOT_SETTINGS,
  EMBEDDABLE_BOOKING_SETTINGS,
  GOOGLE_WALLET_SETTINGS,
  OWNER_AUTH_SETTINGS,
  PUBLIC_LISTINGS_SETTINGS,
  PUBLIC_NAV_SETTINGS,
} from "./prefix-setting-keys.ts";

export const PREFIXES_A_L = {
  [PUBLIC_PAGES.home.prefix]: {
    ...publicPageRoute(PUBLIC_PAGES.home.path, (pages) => pages.handleHome),
    messageGroups: publicMessageGroups("public-site"),
    settings: [
      ...PUBLIC_NAV_SETTINGS,
      CONFIG_KEYS.HOMEPAGE_TEXT,
      CONFIG_KEYS.COUNTRY,
    ],
  },
  // Address lookup proxy (JSON only): provider choice + its API key. Session
  // resolution (staff skip the rate limit) can hit the owner settings-nag
  // reads, so the owner-auth keys ride along.
  "address-lookup": {
    getOnly: true,
    handler: routerFromModule(
      () => import("#features/public/address-lookup.ts"),
      ({ handleAddressLookupGet }) =>
        defineRoutes({ "GET /address-lookup": handleAddressLookupGet }),
    ),
    messageGroups: ["address-lookup"],
    settings: [
      CONFIG_KEYS.ADDRESS_LOOKUP_PROVIDER,
      CONFIG_KEYS.ADDRESS_LOOKUP_API_KEY,
      ...OWNER_AUTH_SETTINGS,
    ],
  },
  // Everything (can touch any setting).
  admin: {
    handler: routeFromModule(
      () => import("#features/admin/index.ts"),
      "routeAdmin",
    ),
    settings: ADMIN_SETTINGS,
  },
  api: {
    handler: apiPrefixHandler,
    settings: ALL_SNAPSHOT_SETTINGS,
  },
  attachment: {
    getOnly: true,
    handler: routerFromModule(
      () => import("#features/app/attachments.ts"),
      ({ attachmentRoutes }) => attachmentRoutes,
    ),
    settings: [],
  },
  // Booking running total: reprices the cart with the same code path as
  // /ticket, so it needs the same booking-flow settings (not the full
  // snapshot).
  calculate: {
    handler: ticketRoutes,
    messageGroups: publicMessageGroups(
      "payment",
      "questions",
      "tickets",
      "validation",
    ),
    settings: EMBEDDABLE_BOOKING_SETTINGS,
  },
  caldav: {
    getOnly: true,
    handler: feedRoutes,
    messageGroups: ["nouns"],
    settings: ALL_SNAPSHOT_SETTINGS,
  },
  // One public category page. The page lists the category's child categories
  // and its visible listings.
  [PUBLIC_PAGES.category.prefix]: {
    ...publicSiteGetRoute(
      routerFromModule(
        () => import("#features/categories/public-routes.ts"),
        ({ categoryRoutes }) => categoryRoutes,
      ),
    ),
    messageGroups: PUBLIC_LISTINGS_MESSAGE_GROUPS,
    settings: PUBLIC_LISTINGS_SETTINGS,
  },
  // Check-in (owner-authenticated admin view).
  checkin: {
    handler: routeFromModule(
      () => import("#features/checkin/routes.ts"),
      "routeCheckin",
    ),
    messageGroups: [
      ...ADMIN_SHELL_MESSAGE_GROUPS,
      "attendees",
      "check-in",
      "listing-qr",
      "validation",
    ],
    settings: [
      CONFIG_KEYS.COUNTRY,
      CONFIG_KEYS.ATTENDEE_COLUMN_ORDER,
      ...OWNER_AUTH_SETTINGS,
    ],
  },
  // Contact form submission sends an email to the business address.
  [PUBLIC_PAGES.contact.prefix]: {
    gate: requirePublicSiteGet(PUBLIC_PAGES.contact.path),
    handler: getPostRoute(
      () => import("#features/public/pages.ts"),
      "handlePublicContact",
      "handlePublicContactSubmit",
      PUBLIC_PAGES.contact.path,
    ),
    messageGroups: publicMessageGroups("contact", "public-site", "validation"),
    settings: [...PUBLIC_NAV_SETTINGS, CONFIG_KEYS.COUNTRY, ...EMAIL_SETTINGS],
  },
  "custom.css": {
    getOnly: true,
    handler: customCssPrefixHandler,
    settings: [],
  },
  demo: {
    handler: routeFromModule(
      () => import("#features/settings/database-reset.ts"),
      "routeDatabaseReset",
    ),
    messageGroups: [
      ...ADMIN_SHELL_MESSAGE_GROUPS,
      "login",
      "settings",
      "validation",
    ],
    settings: [],
  },
  events: {
    getOnly: true,
    handler: legacyEventsRedirectHandler,
    settings: [],
  },
  // Feeds (ICS/RSS): website title, country (timezone), and listings mode.
  [PUBLIC_PAGES.listingsIcs.prefix]: {
    getOnly: true,
    handler: feedRoutes,
    messageGroups: ["feeds", "nouns"],
    settings: [
      CONFIG_KEYS.WEBSITE_TITLE,
      CONFIG_KEYS.COUNTRY,
      CONFIG_KEYS.PUBLIC_LISTINGS_MODE,
    ],
  },
  gwallet: {
    getOnly: true,
    handler: routeFromModule(
      () => import("#features/wallet/google.ts"),
      "routeGoogleWallet",
    ),
    messageGroups: publicMessageGroups("tickets"),
    settings: [...GOOGLE_WALLET_SETTINGS, CONFIG_KEYS.COUNTRY],
  },
  // Binary and JSON responses, or pure redirects.
  image: {
    getOnly: true,
    handler: routeFromModule(
      () => import("#features/images/proxy.ts"),
      "routeImage",
    ),
    settings: [],
  },
  // Inter-instance machine endpoint: reads built_sites + an env key only.
  instance: {
    handler: routerFromModule(
      () => import("#features/http/instance.ts"),
      ({ instanceRoutes }) => instanceRoutes,
    ),
    settings: [],
  },
  // The non-expiring invoice share link. It renders the frozen body and the
  // shared pay button, and reads the site currency for the amount it charges.
  invoice: {
    handler: routeFromModule(
      () => import("#features/invoices/public-routes.ts"),
      "routeInvoice",
    ),
    messageGroups: publicMessageGroups("invoices", "payment"),
    settings: [CONFIG_KEYS.COUNTRY],
  },
  join: {
    handler: routeFromModule(
      () => import("#features/join/routes.ts"),
      "routeJoin",
    ),
    messageGroups: JOIN_MESSAGE_GROUPS,
    settings: [],
  },
} satisfies Record<string, PrefixSpec>;
