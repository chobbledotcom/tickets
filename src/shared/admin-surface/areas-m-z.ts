// effects: pure
/**
 * The alphabetical second half of the admin-area registry: the areas from
 * `markdownPreview` through `users`. See `areas.ts` for what a declaration
 * means, and join a new area to the half its name sorts into.
 */

import {
  OWNER_AUDIENCE,
  onePageAreas,
  openInReadOnly,
} from "#shared/admin-surface/definitions.ts";
import {
  childWrites,
  contentWrites,
  imageWrites,
  recordArea,
} from "#shared/admin-surface/record-area.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { SETTINGS_ENDPOINT_DESTINATIONS } from "#shared/settings/endpoints.ts";
import {
  EMAILS_ADMIN_PATH,
  EMAILS_CONFIRMATION_PATH,
  LOGISTICS_RUN_SHEET_PATH,
  SETTINGS_PAGE_DESTINATIONS,
} from "#shared/settings/pages.ts";
import { STOCK_SCAN_PATH_PREFIX } from "#shared/stock/labels-and-scans.ts";
import { STOCK_TARGETS } from "#shared/stock/targets.ts";
import {
  CONTENT_ADMIN_LEVELS,
  DOOR_ADMIN_LEVELS,
  SITE_ADMIN_LEVELS,
  STAFF_ADMIN_LEVELS,
} from "#types";

/** The area of one stock record. Staff manage the record, its attributes,
 *  images, notes, and status. Only an owner deletes it. `segment` is the last
 *  part of the path of its list. */
const stockArea = <
  const Name extends string,
  const Singular extends "stockItem" | "stockLocation",
  const BasePath extends `/admin/stock/${string}`,
  const Extra extends Record<string, string> = Record<never, never>,
>(
  name: Name,
  singular: Singular,
  basePath: BasePath,
  extra?: Extra,
) => {
  const itemPath = `${basePath}/:id` as const;
  return recordArea({
    audience: STAFF_ADMIN_LEVELS,
    basePath,
    deleteAudience: OWNER_AUDIENCE,
    // The computed keys hold the literal names that the cast states.
    extraWrites: {
      [`${singular}Attributes`]: `${itemPath}/attributes`,
      [`${singular}Note`]: `${itemPath}/note`,
      [`${singular}NoteDelete`]: {
        audience: OWNER_AUDIENCE,
        pattern: `${itemPath}/note/:noteId/delete`,
      },
      [`${singular}Status`]: `${itemPath}/status`,
      ...imageWrites(singular, itemPath),
      ...ORDERED_LISTS[`${singular}Image`].writes,
      ...((extra ?? {}) as Extra),
    } as Record<`${Singular}Attributes`, `${typeof itemPath}/attributes`> &
      Record<`${Singular}Note`, `${typeof itemPath}/note`> &
      Record<
        `${Singular}NoteDelete`,
        {
          audience: typeof OWNER_AUDIENCE;
          pattern: `${typeof itemPath}/note/:noteId/delete`;
        }
      > &
      Record<`${Singular}Status`, `${typeof itemPath}/status`> &
      ReturnType<typeof imageWrites<Singular, typeof itemPath>> &
      (typeof ORDERED_LISTS)[`${Singular}Image`]["writes"] &
      Extra,
    feature: "warehouse",
    name,
    saveToRecord: true,
    singular,
  });
};

const attachDetachWrites = <
  const Prefix extends string,
  const Base extends string,
  const Segment extends string,
  const Param extends string,
>(
  prefix: Prefix,
  base: Base,
  segment: Segment,
  childParam: Param,
) =>
  ({
    [`${prefix}Attach`]: `${base}/:id/${segment}`,
    [`${prefix}Detach`]: `${base}/:id/${segment}/:${childParam}/detach`,
  }) as {
    readonly [K in `${Prefix}Attach`]: `${Base}/:id/${Segment}`;
  } & {
    readonly [K in `${Prefix}Detach`]: `${Base}/:id/${Segment}/:${Param}/detach`;
  };

/** The admin areas from `markdownPreview` through `users`. */
export const AREAS_M_Z = {
  markdownPreview: {
    audience: CONTENT_ADMIN_LEVELS,
    write: {
      markdownPreview: "/admin/markdown-preview",
    },
  },
  migrate: {
    audience: OWNER_AUDIENCE,
    view: {
      migrateRebuildPayments: "/admin/migrate/rebuild-payment-references",
    },
  },
  modifiers: recordArea({
    audience: STAFF_ADMIN_LEVELS,
    extraWrites: {
      modifierAnswers: "/admin/modifiers/:id/answers",
      modifierLinks: "/admin/modifiers/:id/links",
      modifierRecalculate: "/admin/modifiers/recalculate/:modifierId",
      modifierRevenue: {
        audience: OWNER_AUDIENCE,
        pattern: "/admin/modifiers/:id/revenue",
      },
    },
    name: "modifiers",
    singular: "modifier",
  }),
  news: recordArea({
    audience: SITE_ADMIN_LEVELS,
    basePath: "/admin/site/news",
    extraWrites: {
      ...contentWrites("news", "/admin/site/news/:id"),
      ...ORDERED_LISTS.newsImage.writes,
    },
    name: "news",
    prefix: "news",
    singular: "newsPost",
  }),
  privacy: {
    audience: OWNER_AUDIENCE,
    view: {
      privacy: "/admin/privacy",
      privacyRefund: "/admin/privacy/refunds/:id",
    },
    write: {
      privacyErase: "/admin/privacy/erase",
      privacyOrphans: "/admin/privacy/orphans",
    },
  },
  questions: recordArea({
    audience: OWNER_AUDIENCE,
    extraWrites: {
      ...childWrites(ORDERED_LISTS.answer),
      answerRecalculate: "/admin/questions/:id/answers/:answerId/recalculate",
      questionListings: "/admin/questions/:id/listings",
      ...ORDERED_LISTS.question.writes,
    },
    name: "questions",
    segments: ["listing"],
    singular: "question",
  }),
  // Owner only. An operator adds and deletes a redirect. No form edits one,
  // and a redirect has no page of its own.
  redirects: recordArea({
    audience: OWNER_AUDIENCE,
    detailPage: false,
    editPage: false,
    name: "redirects",
    singular: "redirect",
  }),
  scanner: {
    audience: DOOR_ADMIN_LEVELS,
    view: {
      doors: "/admin/scanner",
      groupScanCache: "/admin/groups/:id/scan-cache",
      groupScanner: "/admin/groups/:id/scanner",
      groupScanSearch: "/admin/groups/:id/scan-search",
      listingScanCache: "/admin/listing/:id/scan-cache",
      listingScanner: "/admin/listing/:id/scanner",
      listingScanSearch: "/admin/listing/:id/scan-search",
    },
    write: {
      groupScan: openInReadOnly("/admin/groups/:id/scan"),
      listingScan: openInReadOnly("/admin/listing/:id/scan"),
    },
  },
  servicing: {
    audience: STAFF_ADMIN_LEVELS,
    view: {
      servicing: "/admin/servicing",
    },
    write: {
      servicingCost: "/admin/servicing/:id/cost/:costId",
      servicingCostReverse: "/admin/servicing/:id/cost/:costId/reverse",
      servicingDelete: "/admin/servicing/:id/delete",
      servicingDuplicate: "/admin/servicing/:id/duplicate",
      servicingEdit: "/admin/servicing/:id",
      servicingNew: "/admin/servicing/new",
    },
  },
  settings: {
    audience: OWNER_AUDIENCE,
    view: {
      ...SETTINGS_PAGE_DESTINATIONS,
      feature: "/admin/features/:slug",
      listingDefaults: "/admin/listing-defaults",
      settings: "/admin/settings",
      settingsEmailsAdmin: EMAILS_ADMIN_PATH,
      settingsEmailsConfirmation: EMAILS_CONFIRMATION_PATH,
    },
    write: SETTINGS_ENDPOINT_DESTINATIONS,
  },
  settingsLogistics: recordArea({
    audience: OWNER_AUDIENCE,
    extraViews: {
      logisticsRunSheet: LOGISTICS_RUN_SHEET_PATH,
    },
    name: "logistics",
    newPage: false,
    prefix: "logistics",
    singular: "logisticsAgent",
  }),
  settingsStatuses: recordArea({
    audience: OWNER_AUDIENCE,
    basePath: "/admin/settings/statuses",
    extraWrites: {
      ...ORDERED_LISTS.status.writes,
    },
    listAfterSave: false,
    name: "statuses",
    newPage: false,
    prefix: "status",
    saveToRecord: true,
    singular: "status",
  }),
  site: {
    audience: SITE_ADMIN_LEVELS,
    view: {
      site: "/admin/site",
      siteContact: "/admin/site/contact",
      siteListings: "/admin/site/listings",
      siteOrder: "/admin/site/order",
    },
    write: {
      siteContactFormToggle: "/admin/site/contact/form",
      siteNewsIntro: "/admin/site/news/intro",
      siteOrderToggle: "/admin/site/order/toggle",
      siteReviewsIntro: "/admin/site/reviews/intro",
      siteReviewsToggle: "/admin/site/reviews/toggle",
    },
  },
  sitePages: recordArea({
    audience: SITE_ADMIN_LEVELS,
    basePath: "/admin/site/pages",
    extraWrites: {
      ...contentWrites("sitePage", "/admin/site/pages/:id"),
      ...ORDERED_LISTS.sitePageImage.writes,
      ...ORDERED_LISTS.sitePageItem.writes,
      sitePageItemRemove:
        "/admin/site/pages/:id/items/:itemType/:itemId/remove",
      sitePageItems: "/admin/site/pages/:id/items",
      ...ORDERED_LISTS.sitePage.writes,
    },
    name: "sitePages",
    prefix: "sitePage",
    singular: "sitePage",
  }),
  siteReviews: recordArea({
    audience: SITE_ADMIN_LEVELS,
    basePath: "/admin/site/reviews",
    detailPage: false,
    name: "siteReviews",
    prefix: "review",
    singular: "review",
  }),
  // Staff review upcoming-day stock demand/supply and approve suggested plans.
  stockForecast: {
    audience: STAFF_ADMIN_LEVELS,
    feature: "warehouse",
    view: { stockForecast: "/admin/stock/forecast" },
    write: { stockForecastApprove: "/admin/stock/forecast/approve" },
  },
  // Staff print QR label sheets.
  ...onePageAreas(
    STAFF_ADMIN_LEVELS,
    {
      stockLabels: "/admin/stock/labels",
    },
    "warehouse",
  ),
  // Staff manage the stock that the warehouse holds. Only an owner deletes
  // an item.
  stockItems: stockArea(
    "stockItems",
    STOCK_TARGETS.stock_item.singular,
    STOCK_TARGETS.stock_item.basePath,
    {
      stockAllocationMarkLost: "/admin/stock/allocations/:id/mark-lost",
      stockAllocationTransition: "/admin/stock/allocations/transition",
      stockItemHold: `${STOCK_TARGETS.stock_item.basePath}/:id/holds`,
      stockItemHoldRelease: `${STOCK_TARGETS.stock_item.basePath}/:id/holds/release`,
      stockItemTransferHold: `${STOCK_TARGETS.stock_item.basePath}/:id/transfer-hold`,
      ...attachDetachWrites(
        "stockItemAccessory",
        STOCK_TARGETS.stock_item.basePath,
        "accessories",
        "accessoryId",
      ),
      ...attachDetachWrites(
        "stockItemListing",
        STOCK_TARGETS.stock_item.basePath,
        "listings",
        "listingId",
      ),
    },
  ),
  // Staff manage the places that hold stock. Only an owner deletes one.
  stockLocations: stockArea(
    "stockLocations",
    STOCK_TARGETS.stock_location.singular,
    STOCK_TARGETS.stock_location.basePath,
  ),
  // Staff group interchangeable stock items into pools. Only an owner deletes one.
  stockPools: recordArea({
    audience: STAFF_ADMIN_LEVELS,
    basePath: "/admin/stock/pools",
    deleteAudience: OWNER_AUDIENCE,
    extraWrites: attachDetachWrites(
      "stockPoolListing",
      "/admin/stock/pools",
      "listings",
      "listingId",
    ),
    feature: "warehouse",
    name: "stockPools",
    saveToRecord: true,
    singular: "stockPool",
  }),
  // Door staff run the warehouse QR scanner and open scan links.
  stockScanner: {
    audience: DOOR_ADMIN_LEVELS,
    feature: "warehouse",
    view: {
      stockScanItem: `${STOCK_SCAN_PATH_PREFIX}${STOCK_TARGETS.stock_item.scanCode}/:token`,
      stockScanLocation: `${STOCK_SCAN_PATH_PREFIX}${STOCK_TARGETS.stock_location.scanCode}/:token`,
      stockScanner: "/admin/stock/scanner",
    },
  },
  support: {
    audience: OWNER_AUDIENCE,
    view: {
      support: openInReadOnly("/admin/support"),
    },
  },
  users: recordArea({
    audience: OWNER_AUDIENCE,
    editPage: false,
    extraWrites: { userAgents: "/admin/users/:id/agents" },
    name: "users",
    singular: "user",
  }),
  ...onePageAreas(OWNER_AUDIENCE, {
    schemaAtlas: "/admin/schema",
    sessions: "/admin/sessions",
  }),
  ...onePageAreas(STAFF_ADMIN_LEVELS, { sms: "/admin/sms" }),
  // Staff see who subscribed. Only an owner can cancel a subscription.
  subscriptions: {
    audience: STAFF_ADMIN_LEVELS,
    view: { subscriptions: "/admin/subscriptions" },
    write: {
      subscriptionCancel: {
        audience: OWNER_AUDIENCE,
        pattern: "/admin/subscriptions/:id/cancel",
      },
    },
  },
} as const;
