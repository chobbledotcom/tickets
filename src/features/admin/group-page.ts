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
import { once } from "#fp";
import {
  type ActionDef,
  defineEntityPage,
  type EntityPage,
  type TabDef,
} from "#routes/admin/entity-pages.ts";
import { panelTab, writeFormTab } from "#routes/admin/entity-write-tab.ts";
import type { AuthSession } from "#routes/auth.ts";
import { adminDestinationAllowed } from "#shared/admin-surface.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { requireValue } from "#shared/required-value.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import {
  CONTENT_ADMIN_LEVELS,
  type Group,
  isContentRole,
  isOwnerRole,
  isStaffRole,
} from "#types";
import { groupNoteFeature } from "./catalog-notes.ts";
import {
  loadGroupEditPanel,
  loadGroupImagesPanel,
  loadGroupOverview,
  loadGroupRoster,
} from "./group-page-data.ts";

type LoadedGroup = Group & {
  readonly loadOverview: () => ReturnType<typeof loadGroupOverview>;
  readonly loadRoster: () => ReturnType<typeof loadGroupRoster>;
  readonly saleState?: GroupSaleState;
};

/** The banner and panel share one read after the staff tab passes its gate. */
const loadGroupForPage = async (id: number, session: AuthSession) => {
  const group = await getGroupById(id);
  if (!group) return null;
  const canViewLedger = isOwnerRole(session.adminLevel);
  return {
    ...group,
    loadOverview: once(() => loadGroupOverview(group, canViewLedger)),
    loadRoster: once(() => loadGroupRoster(group)),
  };
};

const saleStateOf = (group: LoadedGroup) =>
  requireValue(group.saleState, "Group actions need the member sale state");

/** Gate tabs that expose attendee PII or staff operations. */
const staffOnly = (_group: Group, session: AuthSession): boolean =>
  isStaffRole(session.adminLevel);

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

/** The Edit tab is content-gated but hidden in read-only mode. The global
 * guard redirects the edit route to /read-only. Rather than render a link
 * that immediately bounces, hide the tab: an editor's bare-URL default then
 * cannot resolve onto an un-editable form. */
const editVisible = (): boolean => true;
const imagesVisible = (): boolean => isStorageEnabled();

/** The Actions tab: the export and group-wide links plus the delete danger
 * zone. Open to editors too — they can only use Export, since the group-wide
 * actions and Delete each carry their own `staffOnly` check. */
const actionsTab = (): TabDef<LoadedGroup> => ({
  labelKey: "entity.tab.actions",
  sections: [
    {
      actions: GROUP_ACTIONS,
      kind: "actions",
      prepare: async (group, { session }) =>
        adminDestinationAllowed(
          "groupDeactivate",
          session.adminLevel,
          isReadOnly(),
        )
          ? { ...group, saleState: await getGroupSaleState(group.id) }
          : group,
      titleKey: "entity.tab.actions",
    },
  ],
  slug: "actions",
  visible: (_group, session) => isContentRole(session.adminLevel),
});

/** The tabbed group page. */
export const groupPage: EntityPage<LoadedGroup> = defineEntityPage<LoadedGroup>(
  {
    audience: CONTENT_ADMIN_LEVELS,
    banner: async (group, ctx) => {
      const tab =
        ctx.activeTabSlug === ""
          ? await group.loadOverview()
          : ctx.activeTabSlug === "attendees"
            ? await group.loadRoster()
            : undefined;
      return groupNoteFeature.page.banner(group, ctx, tab?.notes);
    },
    destination: "group",
    load: loadGroupForPage,
    proseExtra: groupNoteFeature.page.noteLinkFor((group) => group),
    tabs: [
      panelTab<LoadedGroup>(
        "",
        "entity.tab.overview",
        async (group) => (await group.loadOverview()).panel,
        staffOnly,
      ),
      panelTab<LoadedGroup>(
        "attendees",
        "entity.tab.attendees",
        async (group) => (await group.loadRoster()).panel,
        staffOnly,
      ),
      {
        // The scanner is served by its own route (GET /admin/groups/:id/
        // scanner, scanner.ts), not by this tab framework's section loaders.
        // The router tries literal paths before this page's /:tab wildcard, so
        // that route always wins. This tab renders no content of its own. Its
        // entry here exists only to promote the link into the top-level tab
        // strip, the same promotion the listing page's scanner tab uses. The
        // gate matches the staff-only gate its route enforces.
        labelKey: "groups.detail.scanner",
        sections: [],
        slug: "scanner",
        visible: staffOnly,
      },
      writeFormTab<LoadedGroup>(
        "edit",
        "entity.tab.edit",
        loadGroupEditPanel,
        editVisible,
      ),
      writeFormTab<LoadedGroup>(
        "images",
        "entity.tab.images",
        loadGroupImagesPanel,
        imagesVisible,
      ),
      actionsTab(),
    ],
    titleOf: (group) => group.name,
  },
);
