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
import {
  type AdminNavEntry,
  SETTINGS_FOOTER_LINKS,
} from "#shared/admin-surface/sections.ts";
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

/** One item on the Settings index page. */
export type SettingsIndexItem = {
  readonly href: string;
  readonly label: string;
  readonly summary: string;
};

/** One diagnostic link rendered at the foot of the Settings index page. */
export type SettingsFooterLink = {
  readonly href: string;
  readonly label: string;
};

const hrefOf = (entry: AdminNavEntry): string =>
  adminDestination(entry.id).pattern;

const canFollow = (entry: AdminNavEntry, ctx: AdminSurfaceContext): boolean =>
  adminDestinationAllowed(entry.id, ctx.adminLevel, ctx.isReadOnly) &&
  (entry.visible === undefined || entry.visible(ctx));

/** Show the links on the active path and their siblings. A detail page marks
 * only its top link. */
export const adminNavigation = (
  active: NavActive,
  ctx: AdminSurfaceContext,
  labelFor: (key: string) => string,
): AdminNavigation => {
  const nodesFor = (
    entries: readonly AdminNavEntry[],
    selected: AdminNavEntry | undefined,
  ): NavNode[] =>
    mapNotNullish((entry: AdminNavEntry) =>
      canFollow(entry, ctx)
        ? {
            active: entry === selected,
            href: hrefOf(entry),
            label: labelFor(entry.labelKey),
            live: true,
          }
        : null,
    )(entries);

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

/** The settings pages and footer links visible to the viewer on `/admin/settings`. */
export const visibleSettingsIndex = (
  ctx: AdminSurfaceContext,
  labelFor: (key: string) => string,
): {
  readonly entries: readonly SettingsIndexItem[];
  readonly footer: readonly SettingsFooterLink[];
} => {
  const settingsSection = requireValue(
    ADMIN_SURFACE.sections.find(({ id }) => id === "settings"),
    "The admin surface has no settings section",
  );
  const visibleMapped = <T>(
    items: readonly AdminNavEntry[],
    build: (entry: AdminNavEntry, base: SettingsFooterLink) => T,
  ): T[] =>
    mapNotNullish((entry: AdminNavEntry) =>
      canFollow(entry, ctx)
        ? build(entry, { href: hrefOf(entry), label: labelFor(entry.labelKey) })
        : null,
    )(items);
  const entries = visibleMapped(settingsSection.children, (entry, base) => ({
    ...base,
    summary: labelFor(
      requireValue(
        entry.summaryKey,
        `Settings nav entry "${entry.id}" lacks a summaryKey`,
      ),
    ),
  }));
  const footer = visibleMapped(SETTINGS_FOOTER_LINKS, (_entry, base) => base);
  return { entries, footer };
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
