// effects: pure
/**
 * The alphabetical first half of the admin-area registry: the areas from
 * `apiKeys` through `listings`. See `areas.ts` for what a declaration means,
 * and join a new area to the half its name sorts into.
 */

import {
  OWNER_AUDIENCE,
  onePageAreas,
  openInReadOnly,
} from "#shared/admin-surface/definitions.ts";
import {
  childWrites,
  imageWrites,
  recordArea,
} from "#shared/admin-surface/record-area.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import {
  ALL_ADMIN_LEVELS,
  CONTENT_ADMIN_LEVELS,
  DELIVERY_ADMIN_LEVELS,
  STAFF_ADMIN_LEVELS,
} from "#types";

/** A route gated by the warehouse admin feature flag. */
const warehouseRoute = <const Pattern extends string>(pattern: Pattern) => ({
  feature: "warehouse" as const,
  pattern,
});

/** A route open to content admins in an area whose default is staff. */
const contentRoute = <const Pattern extends string>(pattern: Pattern) => ({
  audience: CONTENT_ADMIN_LEVELS,
  pattern,
});

/** Writes open to content admins in an area whose default is staff. */
const contentRoutes = <const Writes extends Readonly<Record<string, string>>>(
  writes: Writes,
) =>
  Object.fromEntries(
    Object.entries(writes).map(([id, pattern]) => [id, contentRoute(pattern)]),
  ) as {
    readonly [Id in keyof Writes]: {
      audience: typeof CONTENT_ADMIN_LEVELS;
      pattern: Writes[Id];
    };
  };

/** The admin areas from `apiKeys` through `listings`. */
/* jscpd:ignore-start -- declarative admin surface area declarations */
export const AREAS_A_L = {
  apiKeys: {
    audience: OWNER_AUDIENCE,
    view: {
      apiKey: "/admin/api-keys/:apiKeyId",
      apiKeyDocs: "/admin/api-keys/docs",
      apiKeys: "/admin/api-keys",
    },
    write: {
      apiKeyDelete: "/admin/api-keys/:apiKeyId/delete",
    },
  },
  attendeeNotes: {
    audience: STAFF_ADMIN_LEVELS,
    write: {
      attendeeNote: "/admin/attendee/:attendeeId/note",
      attendeeNoteDelete: "/admin/attendee/:attendeeId/note/:noteId/delete",
    },
  },
  attendeeRefunds: {
    audience: OWNER_AUDIENCE,
    write: {
      attendeeRefund: "/admin/attendees/:attendeeId/refund",
      listingRefundAll: "/admin/listing/:id/refund-all",
    },
  },
  attendees: {
    audience: STAFF_ADMIN_LEVELS,
    segments: ["listing"],
    view: {
      attendee: "/admin/attendees/:attendeeId",
      attendeeCheckin: "/admin/listing/:id/attendee/:attendeeId/checkin",
      attendees: "/admin/attendees",
      attendeesCsv: "/admin/attendees/csv",
    },
    write: {
      attendeeActions: "/admin/attendees/:attendeeId/actions",
      attendeeDelete: "/admin/attendees/:attendeeId/delete",
      attendeeDeleteHiddenAnswers:
        "/admin/attendees/:attendeeId/delete-hidden-answers",
      attendeeEdit: "/admin/attendees/:attendeeId/edit",
      attendeeLogistics: "/admin/attendees/:attendeeId/logistics",
      attendeeMerge: "/admin/attendees/:attendeeId/merge",
      attendeeNew: "/admin/attendees/new",
      attendeePaymentReview: {
        audience: OWNER_AUDIENCE,
        pattern: "/admin/attendees/:attendeeId/payment-review",
      },
      attendeeRefreshPayment: openInReadOnly(
        "/admin/attendees/:attendeeId/refresh-payment",
      ),
      attendeeResend: "/admin/attendees/:attendeeId/resend-notification",
      attendeeStock: warehouseRoute("/admin/attendees/:attendeeId/stock"),
      attendeeStockAllocate: warehouseRoute(
        "/admin/attendees/:attendeeId/stock/allocate",
      ),
      listingAttendeeAdd: "/admin/listing/:listingId/attendee",
      listingAttendeeCheckin: openInReadOnly(
        "/admin/listing/:listingId/attendee/:attendeeId/checkin",
      ),
      listingAttendeeDeleteIncomplete:
        "/admin/listing/:listingId/attendee/:attendeeId/delete-incomplete",
    },
  },
  attributes: recordArea({
    audience: OWNER_AUDIENCE,
    extraWrites: {
      ...ORDERED_LISTS.attribute.writes,
      ...childWrites(ORDERED_LISTS.attributeOption),
    },
    name: "attributes",
    segments: ["listing"],
    singular: "attribute",
  }),
  auth: {
    // Signing in and out is how every role reaches, or leaves, the rest.
    audience: ALL_ADMIN_LEVELS,
    view: {
      login: { pattern: "/admin/login", readOnlyWrite: "always" },
      logout: { pattern: "/admin/logout", readOnlyWrite: "always" },
    },
  },
  backup: {
    audience: OWNER_AUDIENCE,
    view: {
      backup: "/admin/backup",
      backupDownload: "/admin/backup/download/:filename",
    },
    write: {
      backupCreate: openInReadOnly("/admin/backup/create"),
    },
  },
  bookingOptions: {
    audience: CONTENT_ADMIN_LEVELS,
    view: {
      bookingOptions: "/admin/bookings/options",
    },
  },
  builtSites: recordArea({
    audience: OWNER_AUDIENCE,
    basePath: "/admin/built-sites",
    extraWrites: {
      builtSiteAddSecrets: "/admin/built-sites/:id/add-secrets",
      builtSiteAddUptimeMonitor: "/admin/built-sites/:id/add-uptime-monitor",
      builtSiteBumpDeadline: "/admin/built-sites/:id/bump-deadline",
      builtSiteCompleteDatabaseKeyRotation: {
        // The timer page's meta refresh opens this GET, so read-only mode
        // keeps serving it instead of redirecting it.
        pattern: "/admin/built-sites/:id/rotate-database-key/complete",
        readOnlyGet: true,
      },
      builtSiteOverrideDeadline: "/admin/built-sites/:id/override-deadline",
      builtSiteProvisionRenewal: "/admin/built-sites/:id/provision-renewal",
      builtSiteProvisionScheduler: "/admin/built-sites/:id/provision-scheduler",
      builtSiteReSyncDeadline: "/admin/built-sites/:id/re-sync-deadline",
      builtSiteRotateDatabaseKey: {
        // The POST's redirect opens this GET, which carries the timer page's
        // signed link, so read-only mode keeps serving it.
        pattern: "/admin/built-sites/:id/rotate-database-key",
        readOnlyGet: true,
      },
      builtSiteRotateRenewalToken:
        "/admin/built-sites/:id/rotate-renewal-token",
      builtSiteSupportMessage: {
        // The tab renders the stored message for a read-only viewer, so
        // read-only mode keeps serving the route's GET.
        pattern: "/admin/built-sites/:id/support-message",
        readOnlyGet: true,
      },
    },
    name: "builtSites",
    saveToRecord: true,
    singular: "builtSite",
  }),
  bulkEmail: {
    audience: OWNER_AUDIENCE,
    view: {
      emailPreview: "/admin/emails/preview",
      emails: "/admin/emails",
    },
    write: {
      emailSend: "/admin/emails/send",
      emailTemplateDelete: "/admin/emails/templates/:id/delete",
      emailTemplateSave: "/admin/emails/templates",
    },
  },
  calendar: {
    audience: STAFF_ADMIN_LEVELS,
    view: {
      calendar: "/admin/calendar",
      calendarExport: "/admin/calendar/export",
    },
  },
  catalogTransfer: {
    audience: CONTENT_ADMIN_LEVELS,
    view: {
      groupExportJson: "/admin/groups/:id/export.json",
      listingExportJson: "/admin/listing/:id/export.json",
    },
    write: {
      catalogImport: "/admin/catalog/import",
    },
  },
  categories: recordArea({
    audience: CONTENT_ADMIN_LEVELS,
    extraWrites: {
      ...ORDERED_LISTS.category.writes,
    },
    name: "categories",
    saveToRecord: true,
    singular: "category",
  }),
  dashboard: {
    audience: STAFF_ADMIN_LEVELS,
    // The welcome-dismiss POST renders no page of its own. Its handler gates
    // the owner role and the CSRF token itself.
    segments: ["welcome"],
    view: {
      home: "/admin/",
      listings: { audience: CONTENT_ADMIN_LEVELS, pattern: "/admin/listings" },
      listingsCsv: "/admin/listings/csv",
      log: "/admin/log",
    },
    write: {
      welcomeDismiss: {
        audience: OWNER_AUDIENCE,
        pattern: "/admin/welcome/dismiss",
      },
    },
  },
  debug: {
    audience: OWNER_AUDIENCE,
    view: {
      debug: "/admin/debug",
    },
    write: {
      debugSentry: openInReadOnly("/admin/debug/sentry"),
    },
  },
  deliveries: {
    // The run sheet is a delivery agent's only page, so it admits agents as
    // well as staff — the same roles `deliveryPage` lets through.
    audience: DELIVERY_ADMIN_LEVELS,
    view: {
      deliveries: "/admin/deliveries",
    },
    write: {
      deliveriesMark: openInReadOnly("/admin/deliveries/mark"),
      deliveriesStock: warehouseRoute("/admin/deliveries/stock"),
    },
  },
  // The group-wide actions the group page's Actions tab links to. Each writes
  // the group's member listings, so each stays staff-only.
  groupActions: {
    audience: STAFF_ADMIN_LEVELS,
    write: {
      groupDeactivate: "/admin/groups/:id/deactivate",
      groupDuplicate: "/admin/groups/:id/duplicate",
      groupReactivate: "/admin/groups/:id/reactivate",
    },
  },
  groups: recordArea({
    audience: CONTENT_ADMIN_LEVELS,
    deleteAudience: STAFF_ADMIN_LEVELS,
    extraWrites: {
      groupAddListings: "/admin/groups/:id/add-listings",
      ...imageWrites("group", "/admin/groups/:id"),
      ...ORDERED_LISTS.groupImage.writes,
      groupNote: {
        audience: STAFF_ADMIN_LEVELS,
        pattern: "/admin/groups/:id/note",
      },
      groupNoteDelete: {
        audience: STAFF_ADMIN_LEVELS,
        pattern: "/admin/groups/:id/note/:noteId/delete",
      },
      groupRemoveListings: "/admin/groups/:id/remove-listings",
      groupSetListings: "/admin/groups/:id/set-listings",
    },
    name: "groups",
    saveToRecord: true,
    singular: "group",
  }),
  guide: {
    audience: STAFF_ADMIN_LEVELS,
    view: {
      formatting: {
        audience: CONTENT_ADMIN_LEVELS,
        pattern: "/admin/formatting",
      },
      guide: "/admin/guide",
    },
  },
  holidays: recordArea({
    audience: OWNER_AUDIENCE,
    name: "holidays",
    newPage: false,
    saveToRecord: true,
    singular: "holiday",
  }),
  images: recordArea({
    audience: CONTENT_ADMIN_LEVELS,
    detailPage: false,
    extraViews: { imageOptions: "/admin/images/options" },
    name: "images",
    singular: "image",
  }),
  // Staff only: an invoice can be created only by an owner or a manager.
  invoices: recordArea({
    audience: STAFF_ADMIN_LEVELS,
    editPage: false,
    extraWrites: {
      invoiceCancel: "/admin/invoices/:id/cancel",
      invoicePreview: "/admin/invoices/preview",
    },
    name: "invoices",
    singular: "invoice",
  }),
  ledger: {
    audience: OWNER_AUDIENCE,
    view: {
      ledger: "/admin/ledger",
      ledgerAccount: "/admin/ledger/:type/:ref",
    },
    write: {
      ledgerAdd: "/admin/ledger/:type/:ref/add",
      ledgerEdit: "/admin/ledger/entries/:id/edit",
      ledgerEntryDelete: "/admin/ledger/entries/:id/delete",
    },
  },
  listingQr: {
    audience: STAFF_ADMIN_LEVELS,
    view: {
      listingQrJson: "/admin/listing/:id/qr.json",
    },
  },
  listings: {
    audience: STAFF_ADMIN_LEVELS,
    view: {
      // A record page opens on the first tab its viewer can see, so an editor
      // reaches it and lands on Edit. The staff-only tabs stay shut.
      listing: contentRoute("/admin/listing/:id"),
      listingAttendeesCsv: "/admin/listing/:id/attendees.csv",
      listingExport: "/admin/listing/:id/export",
    },
    write: {
      listingAttachmentDelete: contentRoute(
        "/admin/listing/:id/attachment/delete",
      ),
      listingAttributes: {
        audience: OWNER_AUDIENCE,
        pattern: "/admin/listing/:id/attributes",
      },
      listingChildren: contentRoute("/admin/listing/:id/children"),
      listingCreate: contentRoute("/admin/listing"),
      listingDeactivate: "/admin/listing/:id/deactivate",
      listingDelete: "/admin/listing/:id/delete",
      listingDuplicate: contentRoute("/admin/listing/:id/duplicate"),
      listingEdit: contentRoute("/admin/listing/:id/edit"),
      ...contentRoutes(ORDERED_LISTS.listingImage.writes),
      listingImages: contentRoute("/admin/listing/:id/images"),
      listingIncome: {
        audience: OWNER_AUDIENCE,
        pattern: "/admin/listing/:id/income",
      },
      ...contentRoutes(ORDERED_LISTS.listing.writes),
      listingNew: contentRoute("/admin/listing/new"),
      listingNote: "/admin/listing/:id/note",
      listingNoteDelete: "/admin/listing/:id/note/:noteId/delete",
      listingQr: "/admin/listing/:id/qr",
      listingQuestions: {
        audience: OWNER_AUDIENCE,
        pattern: "/admin/listing/:id/questions",
      },
      listingReactivate: "/admin/listing/:id/reactivate",
      listingRecalculate: "/admin/listings/recalculate/:listingId",
      listingStock: warehouseRoute("/admin/listing/:id/stock"),
      listingStockPoolAttach: warehouseRoute("/admin/listing/:id/stock/pools"),
    },
  },
  ...onePageAreas(OWNER_AUDIENCE, {
    builder: "/admin/builder",
    // The owner's read-only view of where their records also appear. The
    // admin API writes this directory. The page only shows what the database
    // holds.
    externalSources: "/admin/external-sources",
  }),
  ...onePageAreas(STAFF_ADMIN_LEVELS, {
    contactHistory: "/admin/history/:hmac",
  }),
} as const;
/* jscpd:ignore-end */
