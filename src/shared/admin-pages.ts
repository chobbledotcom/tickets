// effects: pure

import type { NavLevel, NavNode } from "#features/site-pages/types.ts";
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
  adminRouteOpen,
} from "#shared/admin-surface.ts";
import { normalizePath } from "#shared/path.ts";
import type { SiteMode } from "#shared/read-only-mode.ts";
import { requireValue } from "#shared/required-value.ts";
import type { AdminLevel, LabeledLink } from "#types";

interface AdminNavigation {
  readonly levels: readonly NavLevel[];
  readonly root: readonly NavNode[];
}

/** One item on the Settings index page. */
export type SettingsIndexItem = LabeledLink & {
  readonly summary: string;
};

const hrefOf = (entry: AdminNavEntry): string =>
  adminDestination(entry.id).pattern;

/** True when the viewer's role, the read-only state, and any feature gate
 *  allow this navigation entry. */
export const adminEntryAllowed = (
  entry: AdminNavEntry,
  ctx: AdminSurfaceContext,
): boolean =>
  adminDestinationAllowed(entry.id, ctx.adminLevel, ctx.mode) &&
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
      adminEntryAllowed(entry, ctx)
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
  const path = found?.every((entry) => adminEntryAllowed(entry, ctx))
    ? found
    : [];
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
  readonly footer: readonly LabeledLink[];
} => {
  const settingsSection = requireValue(
    ADMIN_SURFACE.sections.find(({ id }) => id === "settings"),
    "The admin surface has no settings section",
  );
  const visibleMapped = <T>(
    items: readonly AdminNavEntry[],
    build: (entry: AdminNavEntry, base: LabeledLink) => T,
  ): T[] =>
    mapNotNullish((entry: AdminNavEntry) =>
      adminEntryAllowed(entry, ctx)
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

export const readOnlyWriteRoutePatterns = (
  mode: Exclude<SiteMode, "normal">,
): readonly string[] =>
  routePatterns((route) => adminRouteOpen(route, mode, "POST"));

/** Both restricted modes keep the same pages open. */
export const readOnlyGetRoutePatterns = (): readonly string[] =>
  routePatterns((route) => !adminRouteOpen(route, "read-only", "GET"));
