// effects: pure
/**
 * The admin surface every consumer reads: each route by id, and the segments
 * each area serves. Both derive from the one declaration in
 * `admin-surface/areas.ts`.
 */

import { ADMIN_AREAS } from "#shared/admin-surface/areas.ts";
import {
  type AdminDestinationDef,
  foldAdminAreas,
} from "#shared/admin-surface/definitions.ts";
import type {
  AdminDestinationId,
  AdminPathParams,
  AdminPatternFor,
  RecordAreaId,
  RecordAreaIds,
  RecordAreaPatterns,
} from "#shared/admin-surface/ids.ts";
import { ADMIN_SECTIONS } from "#shared/admin-surface/sections.ts";
import type { SiteMode } from "#shared/read-only-mode.ts";
import {
  fillRoutePattern,
  isNumericRouteParam,
  routeParamNames,
} from "#shared/route-pattern.ts";
import type { AdminLevel } from "#types";

export type {
  AdminDestinationId,
  AdminPathParams,
  AdminPatternFor,
  RecordAreaId,
  RecordAreaIds,
  RecordAreaPatterns,
};

const folded = foldAdminAreas(ADMIN_AREAS);

/** The route ids the record of one record area reads. */
export const recordAreaIds = (
  area: RecordAreaId,
): RecordAreaIds<RecordAreaId> => ADMIN_AREAS[area].record;

/** Look up a declared id, including ids read from the validated table. */
const destinationFor = (id: string): AdminDestinationDef => {
  const destination = folded.destinations[id];
  if (!destination) throw new Error(`No admin route is declared as "${id}"`);
  return destination;
};

/** The route declared under a typed destination id. */
export const adminDestination = (id: AdminDestinationId): AdminDestinationDef =>
  destinationFor(id);

/**
 * The path a route declares. It keeps the literal type the table wrote. A route
 * table binds its handlers under this path, so the router and the surface share
 * one string.
 *
 * The declared type names the literal. The fold works over plain data and
 * cannot carry that type through, so the value is named here. A test reads
 * every id back to prove the two agree.
 */
export const adminPattern = <Id extends AdminDestinationId>(
  id: Id,
): AdminPatternFor<Id> => adminDestination(id).pattern as AdminPatternFor<Id>;

export const adminPath = <Id extends AdminDestinationId>(
  id: Id,
  params: AdminPathParams<Id>,
): string =>
  fillRoutePattern(
    adminDestination(id).pattern,
    (name) => params[name as keyof AdminPathParams<Id>],
  );

/** The route declared at a path or under an id. A route table key is a path.
 * A handler that knows its declaration passes the id. */
export const adminDestinationAt = (route: string): AdminDestinationDef => {
  const destination = folded.byPattern[route] ?? folded.destinations[route];
  if (!destination) {
    throw new Error(`No admin route is declared at "${route}"`);
  }
  return destination;
};

/** The route at a path or id, or null when the surface declares none. */
export const adminDestinationAtOrNull = (
  route: string,
): AdminDestinationDef | null =>
  folded.byPattern[route] ?? folded.destinations[route] ?? null;

/**
 * The roles that can reach any part of one record's page: the page itself and
 * every route beneath it. This is the floor an entity page's guard enforces,
 * because a tab open to a wider role sits under the same path.
 *
 * A tab still decides for itself who sees it. Widening a route under a page
 * widens this floor, and the tab gates below it are what keep that safe.
 */
export const adminPageAudience = (
  route: AdminDestinationDef,
): readonly AdminLevel[] => {
  const { pattern } = route;
  return [
    ...new Set(
      Object.values(folded.destinations)
        .filter(
          (destination) =>
            destination.pattern === pattern ||
            destination.pattern.startsWith(`${pattern}/`),
        )
        .flatMap((destination) => destination.audience),
    ),
  ];
};

const recordPath = (
  { id, pattern }: AdminDestinationDef,
  record: string | number,
): string => {
  if (routeParamNames(pattern).length !== 1) {
    throw new Error(`Admin route "${id}" does not address one record`);
  }
  return fillRoutePattern(pattern, () => record);
};

/** The path to one record, whatever the route calls its parameter. */
export const adminRecordPath = (
  id: AdminDestinationId,
  record: string | number,
): string => recordPath(adminDestination(id), record);

/** A generated CRUD save uses its route's override, or its collection list.
 *  A record can override the landing for its own surface. */
export const afterSavePath = (
  route: AdminDestinationDef,
  list: AdminDestinationId,
  record: number,
  landingOverride?: AdminDestinationId,
): string => {
  const landing = destinationFor(landingOverride ?? route.afterSave ?? list);
  return landing.pattern.includes(":")
    ? recordPath(landing, record)
    : landing.pattern;
};

/** One path a pattern can serve. Numeric parameters take a plausible id and
 * the rest take a word. That is enough for the router to match the route and
 * for a guard to run. A caller asks this before it looks any record up. */
export const oneServedPath = (pattern: string): string =>
  fillRoutePattern(pattern, (name) =>
    isNumericRouteParam(name) ? "1" : "value",
  ).replace(/\/$/, "");

/** A page can stay open for inspection even when its form cannot submit. */
export const adminRouteOpen = (
  route: AdminDestinationDef,
  mode: SiteMode,
  method: "GET" | "POST",
): boolean => {
  if (mode === "normal") return true;
  if (method === "GET") {
    return (
      route.intent === "view" ||
      route.readOnlyGet === true ||
      route.readOnlyWrite !== undefined
    );
  }
  return route.readOnlyWrite === "always" || route.readOnlyWrite === mode;
};

export const adminDestinationAllowed = (
  id: AdminDestinationId,
  adminLevel: AdminLevel,
  mode: SiteMode,
  method: "GET" | "POST" = "GET",
): boolean => {
  const route = adminDestination(id);
  return (
    route.audience.includes(adminLevel) && adminRouteOpen(route, mode, method)
  );
};

export const ADMIN_SURFACE = {
  areas: folded.areas,
  destinations: folded.destinations,
  sections: ADMIN_SECTIONS,
} as const;

/** The record page path a record area declares. */
export const recordAreaPatterns = <Area extends RecordAreaId>(
  area: Area,
): RecordAreaPatterns<Area> =>
  ({
    detail: adminDestination(recordAreaIds(area).detail).pattern,
  }) as RecordAreaPatterns<Area>;
