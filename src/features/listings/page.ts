/**
 * The tabbed /admin/listing/:id entity page. The banner holds the deactivated
 * alert and the listing's notes, so neither hides behind one tab. Sub-action
 * POST handlers keep their own routes, so this file owns only the GET surface.
 */

import { listingRecipientEmailPart } from "#db/attendees/pii.ts";
import { knownPart } from "#db/fill-together.ts";
import { settingsRead } from "#db/settings/read.ts";
import { listingNoteFeature } from "#features/admin/catalog-notes.ts";
import { catalogTabs, staffOnly } from "#features/admin/catalog-tabs.ts";
import {
  type ActionDef,
  actionSection,
  defineEntityPage,
  type EntityPage,
  panelPart,
  type TabDef,
} from "#features/admin/entity-pages.ts";
import { panelTab, writeFormTab } from "#features/admin/entity-write-tab.ts";
import type { AuthSession } from "#features/auth/index.ts";
import { adminDestinationAllowed } from "#shared/admin-surface/index.ts";
import { targetQuery } from "#shared/bulk-email-targets/registry.ts";
import { siteMode } from "#shared/read-only-mode.ts";
import { requireRequestPrivateKey } from "#shared/session/private-key.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import {
  CONTENT_ADMIN_LEVELS,
  isContentRole,
  isOwnerRole,
  isPaidListing,
} from "#types";
import {
  type LoadedListing,
  listingBannerPart,
  listingOverviewPanel,
  listingPageEntityPart,
  listingRosterPanel,
} from "./page-data.ts";
import {
  listingActivity,
  listingAttributes,
  listingEditPanel,
  listingImages,
  listingQr,
  listingQuestions,
  listingStock,
} from "./page-management-panels.ts";

type ActionListing = LoadedListing & {
  readonly hasEmailableAttendees: boolean;
};

/** The Actions tab entries. Each destination's declaration gives the action
 * its audience and its address. A route that narrows also hides its link.
 * The tab is open to content roles. Duplicate and Export are safe for an
 * editor, and the rest stay staff or owner-only. `visible` keeps only the
 * data-dependent gates the declaration cannot express. */
const LISTING_ACTIONS: readonly ActionDef<ActionListing>[] = [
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

const ownerFeature =
  (feature: "questions" | "attributes") => (session: AuthSession) =>
    isOwnerRole(session.adminLevel) && settingsRead.features[feature];

const actionsTab: TabDef<LoadedListing> = {
  labelKey: "entity.tab.actions",
  slug: "actions",
  visibleWhen: (session) => isContentRole(session.adminLevel),
  ...panelPart<LoadedListing, boolean>(
    async (id, { session }) => {
      const canEmail = adminDestinationAllowed(
        "emails",
        session.adminLevel,
        siteMode(),
      );
      if (!canEmail) return knownPart(false);
      const pk = await requireRequestPrivateKey();
      return listingRecipientEmailPart(id, pk);
    },
    (hasEmailableAttendees, entity, ctx) => [
      actionSection(LISTING_ACTIONS, "entity.tab.actions", {
        ctx,
        entity: { ...entity, hasEmailableAttendees },
        recordId: entity.listing.id,
      }),
    ],
  ),
};

const tabs: TabDef<LoadedListing>[] = [
  ...catalogTabs({
    attendees: listingRosterPanel,
    overview: listingOverviewPanel,
  }),
  {
    labelKey: "listings_table.scanner",
    sections: [],
    slug: "scanner",
    visible: (entity) => !entity.listing.purchaseOnly,
    visibleWhen: staffOnly,
  },
  writeFormTab("edit", "entity.tab.edit", listingEditPanel()),
  writeFormTab("images", "entity.tab.images", listingImages, {
    visibleWhen: () => isStorageEnabled(),
  }),
  writeFormTab("attributes", "entity.tab.attributes", listingAttributes, {
    visibleWhen: ownerFeature("attributes"),
  }),
  writeFormTab("questions", "entity.tab.questions", listingQuestions, {
    visibleWhen: ownerFeature("questions"),
  }),
  writeFormTab("stock", "entity.tab.stock", listingStock, {
    visibleWhen: (session) =>
      staffOnly(session) && settingsRead.features.warehouse,
  }),
  writeFormTab("qr", "entity.tab.qr", listingQr, {
    visible: (entity) => entity.publicPage === "available",
    visibleWhen: staffOnly,
  }),
  panelTab("activity", "entity.tab.activity", listingActivity, {
    visibleWhen: staffOnly,
  }),
  actionsTab,
];

export const listingPage: EntityPage<LoadedListing> = defineEntityPage({
  audience: CONTENT_ADMIN_LEVELS,
  bannerPart: listingBannerPart,
  destination: "listing",
  entityPart: listingPageEntityPart,
  proseExtra: listingNoteFeature.page.noteLinkFor(
    ({ listing }: LoadedListing) => listing,
  ),
  tabs,
  titleOf: ({ listing }) => listing.name,
});
