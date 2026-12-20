/**
 * The tabbed /admin/groups/:id entity page. The banner holds the group's
 * notes, so a note never hides behind one tab. Staff can see the Overview
 * and Attendees tabs. Content editors reach Edit, Images, and the safe
 * entries on Actions. Sub-action POST handlers keep their own routes in
 * group-actions.ts, so this file owns only the GET surface.
 */

import {
  type GroupSaleState,
  getGroupSaleState,
} from "#db/groups/sale-state.ts";
import { getGroupById } from "#db/groups.ts";
import {
  type ActionDef,
  defineEntityPage,
  type EntityPage,
  type TabDef,
} from "#routes/admin/entity-pages.ts";
import {
  imagesTab,
  linkTab,
  staffOnly,
  writeFormTab,
} from "#routes/admin/entity-write-tab.ts";
import { adminDestinationAllowed } from "#shared/admin-surface.ts";
import { requireValue } from "#shared/required-value.ts";
import { CONTENT_ADMIN_LEVELS, type Group } from "#types";
import { groupNoteFeature } from "./catalog-notes.ts";
import { catalogTabs } from "./catalog-tabs.ts";
import {
  loadGroupEditPanel,
  loadGroupImagesPanel,
  loadGroupOverview,
  loadGroupRoster,
} from "./group-page-data.ts";

type LoadedGroup = Group & {
  readonly saleState?: GroupSaleState;
};

const saleStateOf = (group: LoadedGroup) =>
  requireValue(group.saleState, "Group actions need the member sale state");

/** The Actions tab entries. Each destination's declaration gives the action
 * its audience and its address. A route that narrows also hides its link.
 * The tab is open to content roles. Export is the only button an editor can
 * use, because the group-wide actions and delete keep staff audiences.
 * `visible` keeps only the data-dependent gates the declaration cannot
 * express. */
const GROUP_ACTIONS: readonly ActionDef<LoadedGroup>[] = [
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
    visible: (group) => saleStateOf(group).activeCount > 0,
  },
  {
    descriptionKey: "group_actions.action_reactivate_group_desc",
    // Every listing is off sale, and there is at least one, so bringing the
    // group back changes something.
    destination: "groupReactivate",
    icon: "rotate-ccw",
    labelKey: "group_actions.action_reactivate_group",
    visible: (group) => {
      const { activeCount, listingCount } = saleStateOf(group);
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

/** Only the two sale actions need the member counts. Both have the same gate. */
const actionsTab = (): TabDef<LoadedGroup> => ({
  labelKey: "entity.tab.actions",
  sections: [
    {
      actions: GROUP_ACTIONS,
      kind: "actions",
      prepare: async (group, { surface }) =>
        adminDestinationAllowed("groupDeactivate", surface)
          ? { ...group, saleState: await getGroupSaleState(group.id) }
          : group,
      titleKey: "entity.tab.actions",
    },
  ],
  slug: "actions",
});

/** The tabbed group page. */
export const groupPage: EntityPage<LoadedGroup> = defineEntityPage<LoadedGroup>(
  {
    audience: CONTENT_ADMIN_LEVELS,
    banner: groupNoteFeature.page.banner,
    destination: "group",
    load: getGroupById,
    proseExtra: groupNoteFeature.page.noteLinkFor((group) => group),
    tabs: [
      ...catalogTabs({
        attendees: loadGroupRoster,
        overview: loadGroupOverview,
      }),
      linkTab<LoadedGroup>("scanner", "groups.detail.scanner", staffOnly),
      writeFormTab<LoadedGroup>("edit", "entity.tab.edit", loadGroupEditPanel),
      imagesTab<LoadedGroup>(loadGroupImagesPanel),
      actionsTab(),
    ],
    titleOf: (group) => group.name,
  },
);
