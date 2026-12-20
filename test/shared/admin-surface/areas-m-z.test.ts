/**
 * The M-Z half of the admin areas table, folded into its routes. A path here
 * is one another module links to, a person types, or a route table binds, so
 * each one is pinned.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { AREAS_M_Z } from "#shared/admin-surface/areas-m-z.ts";
import { foldAdminAreas } from "#shared/admin-surface/definitions.ts";

const { areas, destinations } = foldAdminAreas(AREAS_M_Z);
const routes = Object.values(destinations);

/** Each route that declares `field`, as its id and the declared value. */
const routesDeclaring = (field: "afterSave" | "readOnlyWrite") =>
  routes
    .filter((route) => route[field] !== undefined)
    .map((route) => [route.id, route[field]]);

/* jscpd:ignore-start -- a list of strings, not code */
const PATHS = {
  answerAdd: "/admin/questions/:id/answers",
  answerDelete: "/admin/questions/:id/answers/:answerId/delete",
  answerEdit: "/admin/questions/:id/answers/:answerId/edit",
  answerMoveAfter: "/admin/questions/:id/answers/:answerId/move-after",
  answerMoveBefore: "/admin/questions/:id/answers/:answerId/move-before",
  answerRecalculate: "/admin/questions/:id/answers/:answerId/recalculate",
  doors: "/admin/scanner",
  feature: "/admin/features/:slug",
  groupScan: "/admin/groups/:id/scan",
  groupScanCache: "/admin/groups/:id/scan-cache",
  groupScanner: "/admin/groups/:id/scanner",
  groupScanSearch: "/admin/groups/:id/scan-search",
  listingDefaults: "/admin/listing-defaults",
  listingScan: "/admin/listing/:id/scan",
  listingScanCache: "/admin/listing/:id/scan-cache",
  listingScanner: "/admin/listing/:id/scanner",
  listingScanSearch: "/admin/listing/:id/scan-search",
  logistics: "/admin/logistics",
  logisticsAgent: "/admin/logistics/:id",
  logisticsDelete: "/admin/logistics/:id/delete",
  logisticsEdit: "/admin/logistics/:id/edit",
  logisticsRunSheet: "/admin/logistics/run-sheet",
  markdownPreview: "/admin/markdown-preview",
  migrateRebuildPayments: "/admin/migrate/rebuild-payment-references",
  modifier: "/admin/modifiers/:id",
  modifierAnswers: "/admin/modifiers/:id/answers",
  modifierDelete: "/admin/modifiers/:id/delete",
  modifierEdit: "/admin/modifiers/:id/edit",
  modifierLinks: "/admin/modifiers/:id/links",
  modifierNew: "/admin/modifiers/new",
  modifierRecalculate: "/admin/modifiers/recalculate/:modifierId",
  modifierRevenue: "/admin/modifiers/:id/revenue",
  modifiers: "/admin/modifiers",
  news: "/admin/site/news",
  newsActions: "/admin/site/news/:id/actions",
  newsDelete: "/admin/site/news/:id/delete",
  newsEdit: "/admin/site/news/:id/edit",
  newsImageMoveAfter: "/admin/site/news/:id/images/:imageId/move-after",
  newsImageMoveBefore: "/admin/site/news/:id/images/:imageId/move-before",
  newsImages: "/admin/site/news/:id/images",
  newsImagesUpload: "/admin/site/news/:id/images/upload",
  newsNew: "/admin/site/news/new",
  newsPost: "/admin/site/news/:id",
  privacy: "/admin/privacy",
  privacyErase: "/admin/privacy/erase",
  privacyOrphans: "/admin/privacy/orphans",
  privacyRefund: "/admin/privacy/refunds/:id",
  question: "/admin/questions/:id",
  questionDelete: "/admin/questions/:id/delete",
  questionEdit: "/admin/questions/:id/edit",
  questionListings: "/admin/questions/:id/listings",
  questionMoveAfter: "/admin/questions/:id/move-after",
  questionMoveBefore: "/admin/questions/:id/move-before",
  questionNew: "/admin/questions/new",
  questions: "/admin/questions",
  redirectDelete: "/admin/redirects/:id/delete",
  redirectNew: "/admin/redirects/new",
  redirects: "/admin/redirects",
  reviewDelete: "/admin/site/reviews/:id/delete",
  reviewEdit: "/admin/site/reviews/:id/edit",
  reviewNew: "/admin/site/reviews/new",
  schemaAtlas: "/admin/schema",
  servicing: "/admin/servicing",
  servicingCost: "/admin/servicing/:id/cost/:costId",
  servicingCostReverse: "/admin/servicing/:id/cost/:costId/reverse",
  servicingDelete: "/admin/servicing/:id/delete",
  servicingDuplicate: "/admin/servicing/:id/duplicate",
  servicingEdit: "/admin/servicing/:id",
  servicingNew: "/admin/servicing/new",
  sessions: "/admin/sessions",
  settings: "/admin/settings",
  settingsAccount: "/admin/settings/account",
  settingsAddressLookup: "/admin/settings/address-lookup",
  settingsAdvanced: "/admin/settings/advanced",
  settingsAppearance: "/admin/settings/appearance",
  settingsAppleWallet: "/admin/settings/apple-wallet",
  settingsAttendeeColumnOrder: "/admin/settings/attendee-column-order",
  settingsBookingFee: "/admin/settings/booking-fee",
  settingsBusinessEmail: "/admin/settings/business-email",
  settingsCalendarFeeds: "/admin/settings/calendar-feeds",
  settingsCustomCss: "/admin/settings/custom-css",
  settingsCustomDomain: "/admin/settings/custom-domain",
  settingsCustomDomainValidate: "/admin/settings/custom-domain/validate",
  settingsDomains: "/admin/settings/domains",
  settingsEmail: "/admin/settings/email",
  settingsEmails: "/admin/settings/emails",
  settingsEmailsAdmin: "/admin/settings/emails/admin",
  settingsEmailsConfirmation: "/admin/settings/emails/confirmation",
  settingsEmailTemplatesAdmin: "/admin/settings/email-templates/admin",
  settingsEmailTemplatesConfirmation:
    "/admin/settings/email-templates/confirmation",
  settingsEmailTest: "/admin/settings/email/test",
  settingsEmbedHosts: "/admin/settings/embed-hosts",
  settingsEmbeds: "/admin/settings/embeds",
  settingsExternalOrder: "/admin/settings/external-order",
  settingsFeatures: "/admin/settings/features",
  settingsGoogleWallet: "/admin/settings/google-wallet",
  settingsHeaderImage: "/admin/settings/header-image",
  settingsHeaderImageDelete: "/admin/settings/header-image/delete",
  settingsHostSubdomain: "/admin/settings/host-subdomain",
  settingsListingColumnOrder: "/admin/settings/listing-column-order",
  settingsLogisticsRunSheet: "/admin/settings/logistics-run-sheet",
  settingsPayment: "/admin/settings/payment",
  settingsPaymentProvider: "/admin/settings/payment-provider",
  settingsPaymentProviderRecovery: "/admin/settings/payment-provider-recovery",
  settingsPromoteChobbleTickets: "/admin/settings/promote-chobble-tickets",
  settingsResetDatabase: "/admin/settings/reset-database",
  settingsShowPublicApi: "/admin/settings/show-public-api",
  settingsSiteFooter: "/admin/settings/site-footer",
  settingsSmsGateway: "/admin/settings/sms-gateway",
  settingsSquare: "/admin/settings/square",
  settingsSquareTest: "/admin/settings/square/test",
  settingsSquareWebhook: "/admin/settings/square-webhook",
  settingsStripe: "/admin/settings/stripe",
  settingsStripeTest: "/admin/settings/stripe/test",
  settingsSumup: "/admin/settings/sumup",
  settingsSumupTest: "/admin/settings/sumup/test",
  settingsSuperuser: "/admin/settings/superuser",
  settingsTax: "/admin/settings/tax",
  settingsTerms: "/admin/settings/terms",
  settingsTheme: "/admin/settings/theme",
  settingsWarehouse: "/admin/settings/warehouse",
  site: "/admin/site",
  siteContact: "/admin/site/contact",
  siteContactFormToggle: "/admin/site/contact/form",
  siteListings: "/admin/site/listings",
  siteNewsIntro: "/admin/site/news/intro",
  siteOrder: "/admin/site/order",
  siteOrderToggle: "/admin/site/order/toggle",
  sitePage: "/admin/site/pages/:id",
  sitePageActions: "/admin/site/pages/:id/actions",
  sitePageDelete: "/admin/site/pages/:id/delete",
  sitePageEdit: "/admin/site/pages/:id/edit",
  sitePageImageMoveAfter: "/admin/site/pages/:id/images/:imageId/move-after",
  sitePageImageMoveBefore: "/admin/site/pages/:id/images/:imageId/move-before",
  sitePageImages: "/admin/site/pages/:id/images",
  sitePageImagesUpload: "/admin/site/pages/:id/images/upload",
  sitePageItemMoveAfter:
    "/admin/site/pages/:id/items/:itemType/:itemId/move-after",
  sitePageItemMoveBefore:
    "/admin/site/pages/:id/items/:itemType/:itemId/move-before",
  sitePageItemRemove: "/admin/site/pages/:id/items/:itemType/:itemId/remove",
  sitePageItems: "/admin/site/pages/:id/items",
  sitePageMoveAfter: "/admin/site/pages/:id/move-after",
  sitePageMoveBefore: "/admin/site/pages/:id/move-before",
  sitePageNew: "/admin/site/pages/new",
  sitePages: "/admin/site/pages",
  siteReviews: "/admin/site/reviews",
  siteReviewsIntro: "/admin/site/reviews/intro",
  siteReviewsToggle: "/admin/site/reviews/toggle",
  sms: "/admin/sms",
  status: "/admin/settings/statuses/:id",
  statusDelete: "/admin/settings/statuses/:id/delete",
  statusEdit: "/admin/settings/statuses/:id/edit",
  statuses: "/admin/settings/statuses",
  statusMoveAfter: "/admin/settings/statuses/:id/move-after",
  statusMoveBefore: "/admin/settings/statuses/:id/move-before",
  stockItem: "/admin/stock/items/:id",
  stockItemAccessoryAttach: "/admin/stock/items/:id/accessories",
  stockItemAccessoryDetach:
    "/admin/stock/items/:id/accessories/:accessoryId/detach",
  stockItemAttributes: "/admin/stock/items/:id/attributes",
  stockItemDelete: "/admin/stock/items/:id/delete",
  stockItemEdit: "/admin/stock/items/:id/edit",
  stockItemHold: "/admin/stock/items/:id/holds",
  stockItemHoldRelease: "/admin/stock/items/:id/holds/release",
  stockItemImageMoveAfter: "/admin/stock/items/:id/images/:imageId/move-after",
  stockItemImageMoveBefore:
    "/admin/stock/items/:id/images/:imageId/move-before",
  stockItemImages: "/admin/stock/items/:id/images",
  stockItemImagesUpload: "/admin/stock/items/:id/images/upload",
  stockItemListingAttach: "/admin/stock/items/:id/listings",
  stockItemListingDetach: "/admin/stock/items/:id/listings/:listingId/detach",
  stockItemNew: "/admin/stock/items/new",
  stockItemNote: "/admin/stock/items/:id/note",
  stockItemNoteDelete: "/admin/stock/items/:id/note/:noteId/delete",
  stockItemStatus: "/admin/stock/items/:id/status",
  stockItems: "/admin/stock/items",
  stockLabels: "/admin/stock/labels",
  stockLocation: "/admin/stock/locations/:id",
  stockLocationAttributes: "/admin/stock/locations/:id/attributes",
  stockLocationDelete: "/admin/stock/locations/:id/delete",
  stockLocationEdit: "/admin/stock/locations/:id/edit",
  stockLocationImageMoveAfter:
    "/admin/stock/locations/:id/images/:imageId/move-after",
  stockLocationImageMoveBefore:
    "/admin/stock/locations/:id/images/:imageId/move-before",
  stockLocationImages: "/admin/stock/locations/:id/images",
  stockLocationImagesUpload: "/admin/stock/locations/:id/images/upload",
  stockLocationNew: "/admin/stock/locations/new",
  stockLocationNote: "/admin/stock/locations/:id/note",
  stockLocationNoteDelete: "/admin/stock/locations/:id/note/:noteId/delete",
  stockLocationStatus: "/admin/stock/locations/:id/status",
  stockLocations: "/admin/stock/locations",
  stockPool: "/admin/stock/pools/:id",
  stockPoolDelete: "/admin/stock/pools/:id/delete",
  stockPoolEdit: "/admin/stock/pools/:id/edit",
  stockPoolListingAttach: "/admin/stock/pools/:id/listings",
  stockPoolListingDetach: "/admin/stock/pools/:id/listings/:listingId/detach",
  stockPoolNew: "/admin/stock/pools/new",
  stockPools: "/admin/stock/pools",
  stockScanItem: "/admin/stock/scan/i/:token",
  stockScanLocation: "/admin/stock/scan/l/:token",
  stockScanner: "/admin/stock/scanner",
  subscriptionCancel: "/admin/subscriptions/:id/cancel",
  subscriptions: "/admin/subscriptions",
  support: "/admin/support",
  user: "/admin/users/:id",
  userAgents: "/admin/users/:id/agents",
  userDelete: "/admin/users/:id/delete",
  userNew: "/admin/users/new",
  users: "/admin/users",
};
/* jscpd:ignore-end */

describe("the M-Z admin areas", () => {
  it("declare each route at its own path", () => {
    expect(
      Object.fromEntries(routes.map((route) => [route.id, route.pattern])),
    ).toEqual(PATHS);
  });

  it("serve each area under the segments its paths name", () => {
    expect(areas).toEqual({
      markdownPreview: ["markdown-preview"],
      migrate: ["migrate"],
      modifiers: ["modifiers"],
      news: ["site"],
      privacy: ["privacy"],
      questions: ["questions", "listing"],
      redirects: ["redirects"],
      scanner: ["scanner", "groups", "listing"],
      schemaAtlas: ["schema"],
      servicing: ["servicing"],
      sessions: ["sessions"],
      settings: ["settings", "features", "listing-defaults"],
      settingsLogistics: ["logistics"],
      settingsStatuses: ["settings"],
      site: ["site"],
      sitePages: ["site"],
      siteReviews: ["site"],
      sms: ["sms"],
      stockItems: ["stock"],
      stockLabels: ["stock"],
      stockLocations: ["stock"],
      stockPools: ["stock"],
      stockScanner: ["stock"],
      subscriptions: ["subscriptions"],
      support: ["support"],
      users: ["users"],
    });
  });

  it("keep the scans and the support page open in read-only mode", () => {
    expect(routesDeclaring("readOnlyWrite")).toEqual([
      ["groupScan", "read-only"],
      ["listingScan", "read-only"],
      ["support", "read-only"],
    ]);
    expect(routes.filter((route) => route.readOnlyGet)).toEqual([]);
  });

  it("land a status save on the status page, and a list save on the list", () => {
    expect(routesDeclaring("afterSave")).toEqual([
      ["statusEdit", "status"],
      ["stockItems", "stockItem"],
      ["stockItemEdit", "stockItem"],
      ["stockLocations", "stockLocation"],
      ["stockLocationEdit", "stockLocation"],
      ["stockPools", "stockPool"],
      ["stockPoolEdit", "stockPool"],
    ]);
  });

  it("let only the owner see modifier revenue", () => {
    expect(destinations.modifierRevenue?.audience).toEqual(["owner"]);
    expect(destinations.modifierEdit?.audience).toEqual(["owner", "manager"]);
  });

  it("name the record each record area serves", () => {
    expect(AREAS_M_Z.questions.record).toEqual({
      detail: "question",
      list: "questions",
      remove: "questionDelete",
    });
    expect(AREAS_M_Z.news.record).toEqual({
      detail: "newsPost",
      list: "news",
      remove: "newsDelete",
    });
  });

  it("gate every warehouse area route behind the warehouse feature", () => {
    const stockAreas = new Set([
      "stockItems",
      "stockLabels",
      "stockLocations",
      "stockScanner",
    ]);
    const stockRoutes = routes.filter((route) => stockAreas.has(route.area));
    expect(stockRoutes.length).toBeGreaterThan(0);
    expect(
      stockRoutes.filter((route) => !route.features?.includes("warehouse")),
    ).toEqual([]);
    expect(destinations.stockItemAttributes?.features).toEqual([
      "warehouse",
      "attributes",
    ]);
    expect(destinations.stockLocationAttributes?.features).toEqual([
      "warehouse",
      "attributes",
    ]);
  });
});
