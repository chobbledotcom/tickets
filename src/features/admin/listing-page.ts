/**
 * The tabbed /admin/listing/:id entity page (edit-pages.md, slice 2). The
 * banner holds the deactivated alert and the listing's notes, so neither
 * hides behind one tab. Sub-action POST handlers keep their own routes, so
 * this file owns only the GET surface.
 */

import { settingsRead } from "#db/settings/read.ts";
import {
  type ActionDef,
  defineEntityPage,
  type EntityPage,
  prepareOwnerFields,
  type TabDef,
  visibleTab,
} from "#routes/admin/entity-pages.ts";
import { panelTab, writeFormTab } from "#routes/admin/entity-write-tab.ts";
import type { AuthSession } from "#routes/auth.ts";
import { targetQuery } from "#shared/bulk-email-targets/registry.ts";
import { requireValue } from "#shared/required-value.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import {
  CONTENT_ADMIN_LEVELS,
  isContentRole,
  isOwnerRole,
  isPaidListing,
} from "#types";
import { listingNoteFeature } from "./catalog-notes.ts";
import { catalogTabs, staffOnly } from "./catalog-tabs.ts";
import {
  type ListingPanel,
  type LoadedListing,
  listingHasEmailableAttendees,
  loadListingBanner,
  loadListingForPage,
  loadListingOverview,
  loadListingRoster,
} from "./listing-page-data.ts";
import {
  listingActivity,
  listingAttributes,
  listingImages,
  listingQuestions,
  listingStock,
  loadListingEditPanel,
  loadListingQrPanel,
} from "./listing-page-management-panels.ts";

/** Staff-only, and only when the listing also passes an extra check: for
 * example it is still active, or its public page serves. */
const staffAnd =
  (alsoAllowed: (entity: LoadedListing) => boolean) =>
  (entity: LoadedListing, session: AuthSession): boolean =>
    staffOnly(entity, session) && alsoAllowed(entity);

/** The Actions tab entries. Each destination's declaration gives the action
 * its audience and its address. A route that narrows also hides its link.
 * The tab is open to content roles. Duplicate and Export are safe for an
 * editor, and the rest stay staff or owner-only. `visible` keeps only the
 * data-dependent gates the declaration cannot express. */
const LISTING_ACTIONS: readonly ActionDef<LoadedListing>[] = [
  {
    destination: "listingDuplicate",
    icon: "plus",
    labelKey: "listings_table.duplicate",
  },
  {
    // A JSON export download (see catalog-transfer). Content-gated like the tab,
    // and a read, so — unlike duplicate — it stays available in read-only mode.
    destination: "listingExportJson",
    icon: "save",
    labelKey: "catalog_transfer.export_link",
  },
  {
    // The compose page 404s for a listing target with zero recipients, so a
    // link without emailable attendees is a dead link (AGENTS.md: never render
    // one). The route itself is owner-only, which the destination keeps.
    destination: "emails",
    href: ({ listing }) =>
      `/admin/emails${targetQuery({ kind: "listing", listingId: listing.id })}`,
    icon: "arrow-right",
    labelKey: "common.email",
    visible: (entity) => entity.hasEmailableAttendees,
  },
  {
    danger: true,
    destination: "listingRefundAll",
    icon: "credit-card",
    labelKey: "listings_table.refund_all",
    // Moving money only applies to a paid listing.
    visible: (entity) => isPaidListing(entity.listing),
  },
  {
    danger: true,
    destination: "listingDeactivate",
    icon: "x",
    labelKey: "listings_table.deactivate",
    visible: (entity) => entity.listing.active,
  },
  {
    destination: "listingReactivate",
    icon: "rotate-ccw",
    labelKey: "listings_table.reactivate",
    visible: (entity) => !entity.listing.active,
  },
  {
    danger: true,
    destination: "listingDelete",
    icon: "trash-2",
    labelKey: "common.delete",
  },
];

/** The gate of a shared read must not depend on data from that read. */
const sharedTab = (
  slug: string,
  labelKey: string,
  part: ListingPanel,
  visible: (entity: unknown, session: AuthSession) => boolean,
  tab = writeFormTab,
) => ({
  ...tab<LoadedListing>(slug, labelKey, ({ panel }) =>
    Promise.resolve(requireValue(panel, "Missing listing tab data")),
  ),
  part,
  visible,
});

const ownerFeature =
  (feature: "questions" | "attributes") =>
  (_entity: unknown, session: AuthSession) =>
    isOwnerRole(session.adminLevel) && settingsRead.features[feature];

const tabs: (TabDef<LoadedListing> | ReturnType<typeof sharedTab>)[] = [
  ...catalogTabs<LoadedListing>({
    attendees: loadListingRoster,
    overview: loadListingOverview,
  }),
  {
    // The scanner is served by its own route (GET /admin/listing/:id/scanner,
    // scanner.ts) rather than this tab framework's section loaders. The
    // router tries literal paths before this page's /:tab wildcard. So that
    // route always wins, and this tab renders no content of its own. Its
    // entry here exists only to promote the link into the top-level
    // tab strip (out of the Actions tab's action list). Same slug and same
    // check-in gate the standalone route's link always used.
    labelKey: "listings_table.scanner",
    sections: [],
    slug: "scanner",
    visible: staffAnd((entity) => !entity.listing.purchaseOnly),
  },
  // Editors and above can edit, but not in read-only mode. In that mode the
  // global guard redirects the edit route to /read-only. Hide the tab then
  // rather than render a link that immediately bounces. Then an editor's
  // bare-URL default cannot resolve onto an un-editable form.
  writeFormTab("edit", "entity.tab.edit", (entity, ctx) =>
    loadListingEditPanel(entity, ctx),
  ),
  sharedTab("images", "entity.tab.images", listingImages, () =>
    isStorageEnabled(),
  ),
  sharedTab(
    "attributes",
    "entity.tab.attributes",
    listingAttributes,
    ownerFeature("attributes"),
  ),
  sharedTab(
    "questions",
    "entity.tab.questions",
    listingQuestions,
    ownerFeature("questions"),
  ),
  sharedTab(
    "stock",
    "entity.tab.stock",
    listingStock,
    (entity, session) =>
      staffOnly(entity, session) && settingsRead.features.warehouse,
  ),
  // Staff-only, and only while the listing's public page serves. A child
  // has no standalone page at all, and an inactive listing's page is off.
  // Either tab links straight to a 404. Hidden in read-only mode too: the
  // QR form posts to POST /admin/listing/:id/qr, which the read-only
  // guard default-denies. A followable tab then carries an unsubmittable
  // form.
  writeFormTab(
    "qr",
    "entity.tab.qr",
    (entity) => loadListingQrPanel(entity),
    staffAnd((entity) => entity.publicPage === "available"),
  ),
  sharedTab(
    "activity",
    "entity.tab.activity",
    listingActivity,
    staffOnly,
    panelTab,
  ),
  {
    labelKey: "entity.tab.actions",
    sections: [
      {
        actions: LISTING_ACTIONS,
        kind: "actions",
        // The Email action is the only one gating on hasEmailableAttendees,
        // and its recipient check decrypts PII. So resolve it here, when the
        // Actions tab renders, instead of on every tab's page load.
        // Owner-only (the sole role that sees Email). Other staff skip the
        // decrypt.
        prepare: prepareOwnerFields<LoadedListing>(async (entity) => ({
          hasEmailableAttendees: await listingHasEmailableAttendees(
            entity.listing.id,
          ),
        })),
        titleKey: "entity.tab.actions",
      },
    ],
    slug: "actions",
    // Open to editors too (unlike the other staff-only tabs). They can
    // still only use Duplicate and Export, since every other action above
    // carries its own `staffOnly` check.
    visible: (_entity: unknown, session: AuthSession) =>
      isContentRole(session.adminLevel),
  },
];

const load = (id: number, session: AuthSession, requested: string) => {
  const tab = tabs.find(({ slug }) => slug === requested);
  if (tab && "part" in tab) {
    if (!visibleTab(id, session)(tab)) return Promise.resolve(null);
    return loadListingForPage(id, session, tab.part);
  }
  return loadListingForPage(id, session);
};

export const listingPage: EntityPage<LoadedListing> = defineEntityPage({
  audience: CONTENT_ADMIN_LEVELS,
  banner: loadListingBanner,
  destination: "listing",
  load,
  proseExtra: listingNoteFeature.page.noteLinkFor(
    ({ listing }: LoadedListing) => listing,
  ),
  tabs,
  titleOf: ({ listing }) => listing.name,
});
