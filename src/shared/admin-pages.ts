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
import type { AdminNavEntry } from "#shared/admin-surface/sections.ts";
import { settingsGroupLabelKey } from "#shared/admin-surface/settings-groups.ts";
import {
  ADMIN_SURFACE,
  adminDestination,
  adminDestinationAllowed,
  adminPath,
} from "#shared/admin-surface.ts";
import { normalizePath } from "#shared/path.ts";
import type { NavLevel, NavNode } from "#shared/site-pages/types.ts";
import type { AdminLevel } from "#types";

interface AdminNavigation {
  readonly levels: readonly NavLevel[];
  readonly root: readonly NavNode[];
}

/** Show the links on the active path and their siblings. A detail page marks
 * only its top link. A hidden link cuts off its entire branch. */
export const adminNavigation = (
  active: NavActive,
  ctx: AdminSurfaceContext,
  labelFor: (key: string) => string,
): AdminNavigation => {
  const canFollow = ({ id, visible }: AdminNavEntry): boolean =>
    adminDestinationAllowed(id, ctx.adminLevel, ctx.isReadOnly) &&
    (visible === undefined || visible(ctx));
  const nodesFor = (
    entries: readonly AdminNavEntry[],
    selected: AdminNavEntry | undefined,
  ): NavNode[] =>
    mapNotNullish((entry: AdminNavEntry) => {
      if (!canFollow(entry)) return null;
      return {
        active: entry === selected,
        href: adminDestination(entry.id).pattern,
        label: labelFor(entry.labelKey),
        live: true,
        ...(entry.group === undefined
          ? {}
          : { group: labelFor(settingsGroupLabelKey(entry.group)) }),
      };
    })(entries);

  const route = typeof active === "string" ? active : active.section;
  const found = navPathAtOrNull(route);
  const path = found?.every(canFollow) ? found : [];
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
