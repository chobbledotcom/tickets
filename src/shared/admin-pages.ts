// effects: pure
import { mapNotNullish } from "#fp";
import type {
  AdminDestinationDef,
  AdminSurfaceContext,
} from "#shared/admin-surface/definitions.ts";
import {
  type NavActive,
  navPathAtOrNull,
} from "#shared/admin-surface/faces.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import {
  type AdminNavEntry,
  navPathOrNull,
} from "#shared/admin-surface/sections.ts";
import {
  type SettingsGroupKey,
  settingsGroupLabelKey,
  settingsThemeHref,
} from "#shared/admin-surface/settings-groups.ts";
import {
  ADMIN_SURFACE,
  adminDestination,
  adminDestinationAllowed,
  adminPath,
} from "#shared/admin-surface.ts";
import { normalizePath } from "#shared/path.ts";
import { requireValue } from "#shared/required-value.ts";
import type { NavLevel, NavNode } from "#shared/site-pages/types.ts";
import type { AdminLevel } from "#types";

interface AdminNavigation {
  readonly levels: readonly NavLevel[];
  readonly root: readonly NavNode[];
}

/** One linked page of a settings theme.
 *  @unread-fields dynamic-read: SettingsTabs and TabStrip render the label. */
export type SettingsLink = {
  readonly href: string;
  readonly label: string;
};

/** One tab of a settings theme. The theme page itself is the first tab.
 *  @unread-fields dynamic-read: TabStrip reads active for the current tab. */
export type SettingsTab = SettingsLink & {
  readonly active: boolean;
};

const hrefOf = (entry: AdminNavEntry): string =>
  entry.href ?? adminDestination(entry.id).pattern;

const labelOf = (
  entry: AdminNavEntry,
  labelFor: (key: string) => string,
): string => labelFor(entry.labelKey);

const canFollow = (entry: AdminNavEntry, ctx: AdminSurfaceContext): boolean =>
  adminDestinationAllowed(entry.id, ctx.adminLevel, ctx.isReadOnly) &&
  (entry.visible === undefined || entry.visible(ctx));

/** Show the links on the active path and their siblings. A detail page marks
 * only its top link. A hidden link cuts off its entire branch. */
export const adminNavigation = (
  active: NavActive,
  ctx: AdminSurfaceContext,
  labelFor: (key: string) => string,
  activeHref?: string,
): AdminNavigation => {
  const nodesFor = (
    entries: readonly AdminNavEntry[],
    selected: AdminNavEntry | undefined,
  ): NavNode[] =>
    mapNotNullish((entry: AdminNavEntry) => {
      if (entry.hidden === true || !canFollow(entry, ctx)) return null;
      return {
        active:
          entry === selected ||
          (activeHref !== undefined && hrefOf(entry) === activeHref),
        href: hrefOf(entry),
        label: labelOf(entry, labelFor),
        live: true,
        ...(entry.heading === true ? { heading: true } : {}),
      };
    })(entries);

  const route = typeof active === "string" ? active : active.section;
  const found = navPathAtOrNull(route);
  const path = found?.every((entry) => canFollow(entry, ctx)) ? found : [];
  const levels =
    typeof active === "string"
      ? path.flatMap((entry, index) => {
          if (entry.children.length === 0) return [];
          const nodes = nodesFor(entry.children, path[index + 1]);
          return nodes.length === 0
            ? []
            : [{ label: labelFor(entry.labelKey), nodes }];
        })
      : [];

  return { levels, root: nodesFor(ADMIN_SURFACE.sections, path[0]) };
};

/** The settings pages that belong to one theme and that this viewer can open. */
export const settingsGroupMembers = (
  group: SettingsGroupKey,
  ctx: AdminSurfaceContext,
  labelFor: (key: string) => string,
): SettingsLink[] => {
  const section = requireValue(
    ADMIN_SURFACE.sections.find(({ id }) => id === "settings"),
    "The admin surface has no settings section",
  );
  return mapNotNullish((entry: AdminNavEntry) => {
    if (entry.group !== group || !canFollow(entry, ctx)) return null;
    return {
      href: hrefOf(entry),
      label: labelOf(entry, labelFor),
    };
  })(section.children);
};

type TabsOf = (
  ctx: AdminSurfaceContext,
  labelFor: (key: string) => string,
) => SettingsTab[] | null;

/** The tabs of one theme, or null when the theme has no linked pages. The
 * theme page is the first tab. */
export const settingsGroupTabs: (
  group: SettingsGroupKey,
  activeHref: string,
) => TabsOf = (group, activeHref) => (ctx, labelFor) => {
  const members = settingsGroupMembers(group, ctx, labelFor);
  if (members.length === 0) return null;
  return [
    {
      active: activeHref === settingsThemeHref(group),
      href: settingsThemeHref(group),
      label: labelFor(settingsGroupLabelKey(group)),
    },
    ...members.map((member) => ({
      ...member,
      active: member.href === activeHref,
    })),
  ];
};

/** The theme page that holds one settings page, or null when the route is not
 *  a theme member. */
export const settingsGroupHrefForRoute = (
  route: AdminDestinationId,
): string | null => {
  const entry = navPathOrNull(route)?.at(-1);
  return entry?.group === undefined ? null : settingsThemeHref(entry.group);
};

/** The tabs for the theme that holds one settings page. Null when the page is
 * not a theme member. */
export const settingsGroupTabsForRoute: (route: AdminDestinationId) => TabsOf =
  (route) => (ctx, labelFor) => {
    const entry = navPathOrNull(route)?.at(-1);
    if (entry?.group === undefined) return null;
    return settingsGroupTabs(entry.group, hrefOf(entry))(ctx, labelFor);
  };

/** Where a role lands after signing in: the page its section names, or the
 * first section whose landing route admits the role. The declaration writes
 * the dashboard as "/admin/". The app addresses it as "/admin". */
export const adminLandingPath = (adminLevel: AdminLevel): string => {
  const section = ADMIN_SURFACE.sections.find(
    (candidate) =>
      candidate.landingFor?.[adminLevel] !== undefined ||
      adminDestination(candidate.id).audience.includes(adminLevel),
  );
  if (!section) {
    throw new Error(`No admin landing is declared for "${adminLevel}"`);
  }
  return normalizePath(
    adminDestination(section.landingFor?.[adminLevel] ?? section.id).pattern,
  );
};

/** Where a reader lands after acting on one of a section's records. It lands
 * on the record's own page, or on the section's list when the record has no
 * page. The page opens on the first tab its viewer can see, so every role that
 * reaches this has somewhere to land. */
export const entityReturnPath = (sectionPath: string, id: number): string => {
  const section = ADMIN_SURFACE.sections.find(
    (candidate) => adminDestination(candidate.id).pattern === sectionPath,
  );
  return section?.detail ? adminPath(section.detail, { id }) : sectionPath;
};

/** The patterns of the routes that match one predicate, in declaration order. */
const routePatterns = (
  keep: (route: AdminDestinationDef) => boolean,
): readonly string[] =>
  Object.values(ADMIN_SURFACE.destinations)
    .filter(keep)
    .map((route) => route.pattern);

/** The admin writes read-only mode keeps open. In update mode it keeps only
 * the ones declared `"always"`, because the migration must see a still
 * database. */
export const readOnlyWriteRoutePatterns = (
  updating: boolean,
): readonly string[] =>
  routePatterns(
    (route) =>
      route.readOnlyWrite !== undefined &&
      (!updating || route.readOnlyWrite === "always"),
  );

/** A write whose declaration carries `readOnlyGet` serves a page on its GET
 * (the built-site support message), so read-only mode keeps serving it instead
 * of redirecting it. A write declared `readOnlyWrite` keeps its GET through
 * the same declaration. */
export const readOnlyGetRoutePatterns = (): readonly string[] =>
  routePatterns(
    (route) =>
      route.intent === "write-form" &&
      route.readOnlyGet !== true &&
      route.readOnlyWrite === undefined,
  );
