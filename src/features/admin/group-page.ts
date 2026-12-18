/**
 * The tabbed /admin/groups/:id entity page. The banner holds the group's
 * notes, so a note never hides behind one tab. Overview is staff-only because
 * it decrypts attendee PII. Content editors reach Edit, Images, and the safe
 * entries on Actions. Sub-action POST handlers keep their own routes in
 * group-actions.ts, so this file owns only the GET surface.
 */

import {
  type ActionDef,
  defineEntityPage,
  type EntityPage,
  type TabDef,
} from "#routes/admin/entity-pages.ts";
import {
  imagesTab,
  linkTab,
  panelTab,
  staffOnly,
  writeFormTab,
} from "#routes/admin/entity-write-tab.ts";
import { CONTENT_ADMIN_LEVELS } from "#types";
import { groupNoteFeature } from "./catalog-notes.ts";
import {
  type LoadedGroup,
  loadGroupAttendeesPanel,
  loadGroupEditPanel,
  loadGroupForPage,
  loadGroupImagesPanel,
  loadGroupOverviewPanel,
} from "./group-page-data.ts";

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
    visible: (group) => group.saleState.activeCount > 0,
  },
  {
    descriptionKey: "group_actions.action_reactivate_group_desc",
    // Every listing is off sale, and there is at least one, so bringing the
    // group back changes something.
    destination: "groupReactivate",
    icon: "rotate-ccw",
    labelKey: "group_actions.action_reactivate_group",
    visible: (group) =>
      group.saleState.activeCount === 0 && group.saleState.listingCount > 0,
  },
  {
    danger: true,
    destination: "groupDelete",
    icon: "trash-2",
    labelKey: "groups.detail.delete_group",
  },
];

/** The Actions tab: the export and group-wide links plus the delete danger
 * zone. Open to editors too — they can only use Export, since the group-wide
 * actions and Delete each carry their own `staffOnly` check. */
const actionsTab = (): TabDef<LoadedGroup> => ({
  labelKey: "entity.tab.actions",
  sections: [
    { actions: GROUP_ACTIONS, kind: "actions", titleKey: "entity.tab.actions" },
  ],
  slug: "actions",
});

/** The tabbed group page. */
export const groupPage: EntityPage<LoadedGroup> = defineEntityPage<LoadedGroup>(
  {
    audience: CONTENT_ADMIN_LEVELS,
    banner: groupNoteFeature.page.banner,
    destination: "group",
    load: loadGroupForPage,
    proseExtra: groupNoteFeature.page.noteLinkFor((group) => group),
    tabs: [
      panelTab<LoadedGroup>(
        "",
        "entity.tab.overview",
        (group, ctx) => loadGroupOverviewPanel(group, ctx.surface),
        staffOnly,
      ),
      panelTab<LoadedGroup>(
        "attendees",
        "entity.tab.attendees",
        (group, ctx) => loadGroupAttendeesPanel(group, ctx.surface),
        staffOnly,
      ),
      linkTab<LoadedGroup>("scanner", "groups.detail.scanner", staffOnly),
      writeFormTab<LoadedGroup>("edit", "entity.tab.edit", loadGroupEditPanel),
      imagesTab<LoadedGroup>(loadGroupImagesPanel),
      actionsTab(),
    ],
    titleOf: (group) => group.name,
  },
);
