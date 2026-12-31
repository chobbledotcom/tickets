/**
 * The tabbed /admin/groups/:id entity page. The banner holds the group's
 * notes, so a note never hides behind one tab. Staff can see the Overview
 * and Attendees tabs. Content editors reach Edit, Images, and the safe
 * entries on Actions. Sub-action POST handlers keep their own routes in
 * group-actions.ts, so this file owns only the GET surface.
 */

import { knownPart } from "#db/fill-together.ts";
import {
  type GroupSaleState,
  groupSaleStatePart,
} from "#db/groups/sale-state.ts";
import { groupRowPart } from "#db/groups.ts";
import { groupNoteFeature } from "#features/admin/catalog-notes.ts";
import { catalogTabs, staffOnly } from "#features/admin/catalog-tabs.ts";
import {
  type ActionDef,
  actionSection,
  defineEntityPage,
  type EntityPage,
  type PageCtx,
  panelPart,
} from "#features/admin/entity-pages.ts";
import { panelTab, writeFormTab } from "#features/admin/entity-write-tab.ts";
import { adminDestinationAllowed } from "#shared/admin-surface/index.ts";
import { siteMode } from "#shared/read-only-mode.ts";
import { requireValue } from "#shared/required-value.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { CONTENT_ADMIN_LEVELS, type Group, isContentRole } from "#types";
import {
  groupEditPanel,
  groupImagesPanel,
  groupOverviewPanel,
  groupRosterPanel,
} from "./page-data.ts";

const saleStateOf = (state: GroupSaleState | null) =>
  requireValue(state, "Group actions need the member sale state");

/** The Actions tab entries. Each destination's declaration gives the action
 * its audience and its address. A route that narrows also hides its link.
 * The tab is open to content roles. Export is the only button an editor can
 * use, because the group-wide actions and delete keep staff audiences.
 * `visible` keeps only the data-dependent gates the declaration cannot
 * express. */
const GROUP_ACTIONS: readonly ActionDef<GroupSaleState | null>[] = [
  {
    // A JSON export download (see catalog-transfer). A read, so — unlike the
    // group-wide actions and delete — it stays available in read-only mode.
    destination: "groupExportJson",
    icon: "save",
    labelKey: "catalog_transfer.export_link",
  },
  {
    descriptionKey: "group_actions.action_duplicate_group_desc",
    destination: "groupDuplicate",
    icon: "plus",
    labelKey: "group_actions.action_duplicate_group",
  },
  {
    // At least one listing is still on sale, so taking the group off sale
    // changes something.
    danger: true,
    descriptionKey: "group_actions.action_deactivate_group_desc",
    destination: "groupDeactivate",
    icon: "x",
    labelKey: "group_actions.action_deactivate_group",
    visible: (state) => saleStateOf(state).activeCount > 0,
  },
  {
    descriptionKey: "group_actions.action_reactivate_group_desc",
    // Every listing is off sale, and there is at least one, so bringing the
    // group back changes something.
    destination: "groupReactivate",
    icon: "rotate-ccw",
    labelKey: "group_actions.action_reactivate_group",
    visible: (state) => {
      const { activeCount, listingCount } = saleStateOf(state);
      return activeCount === 0 && listingCount > 0;
    },
  },
  {
    danger: true,
    destination: "groupDelete",
    icon: "trash-2",
    labelKey: "groups.detail.delete_group",
  },
];

/** Editors and staff in read-only mode only need the export. */
const groupActionsPanel = panelPart<Group, GroupSaleState | null>(
  (id, { session }: PageCtx) =>
    adminDestinationAllowed("groupDeactivate", session.adminLevel, siteMode())
      ? groupSaleStatePart(id)
      : knownPart(null),
  (state, group, ctx) => [
    actionSection(GROUP_ACTIONS, "entity.tab.actions", {
      ctx,
      entity: state,
      recordId: group.id,
    }),
  ],
);

/** The tabbed group page. */
export const groupPage: EntityPage<Group> = defineEntityPage<Group>({
  audience: CONTENT_ADMIN_LEVELS,
  bannerPart: groupNoteFeature.page.bannerPart,
  destination: "group",
  entityPart: groupRowPart,
  proseExtra: groupNoteFeature.page.noteLinkFor((group) => group),
  tabs: [
    ...catalogTabs({
      attendees: groupRosterPanel,
      overview: groupOverviewPanel,
    }),
    {
      // The scanner route owns the panel. Only its link belongs here.
      labelKey: "groups.detail.scanner",
      sections: [],
      slug: "scanner",
      visibleWhen: staffOnly,
    },
    writeFormTab("edit", "entity.tab.edit", groupEditPanel),
    writeFormTab("images", "entity.tab.images", groupImagesPanel, {
      visibleWhen: () => isStorageEnabled(),
    }),
    panelTab("actions", "entity.tab.actions", groupActionsPanel, {
      visibleWhen: (session) => isContentRole(session.adminLevel),
    }),
  ],
  titleOf: (group) => group.name,
});
