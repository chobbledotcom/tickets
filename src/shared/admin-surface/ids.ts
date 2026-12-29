// effects: pure
/**
 * The destination ids and path patterns, read back out of the areas table.
 *
 * Every id and pattern in the system comes from here. A link built with
 * `adminPath` names an existing route and fills its real parameters.
 */

import type { ADMIN_AREAS } from "#shared/admin-surface/areas.ts";
import type { RouteParamNames } from "#shared/route-pattern.ts";

type Areas = typeof ADMIN_AREAS;

type ViewsOf<Area> = Area extends { readonly view: infer Group }
  ? Group
  : Record<never, never>;
type WritesOf<Area> = Area extends { readonly write: infer Group }
  ? Group
  : Record<never, never>;

export type AdminAreaId = keyof Areas;

/** An area that `recordArea` declares: the home of one admin record. */
export type RecordAreaId = {
  [Area in keyof Areas]: Areas[Area] extends { readonly record: unknown }
    ? Area
    : never;
}[keyof Areas];

/** The route ids the record of one record area reads, as literal types. */
export type RecordAreaIds<Area extends RecordAreaId> = Areas[Area]["record"];

type RoutesOf<Group> = {
  [Id in keyof Group]: { id: Id; spec: Group[Id] };
}[keyof Group];

type Route = {
  [Area in keyof Areas]:
    | RoutesOf<ViewsOf<Areas[Area]>>
    | RoutesOf<WritesOf<Areas[Area]>>;
}[keyof Areas];

/** Index the declarations once. A route lookup need not check every area. */
type RoutesById = { [Each in Route as Each["id"]]: Each["spec"] };

export type AdminDestinationId = keyof RoutesById;

/** The path out of one route's entry, whichever of the two forms it took. */
type PatternOfSpec<Spec> = Spec extends string
  ? Spec
  : Spec extends { readonly pattern: infer Pattern }
    ? Pattern
    : never;

/** A set of route ids gives the literal paths of all its members. */
export type AdminPatternFor<Id extends AdminDestinationId> = PatternOfSpec<
  RoutesById[Id]
>;

/** The parameter names one route's path carries, or `never` when it carries
 * none. Named so the two checks below read it without repeating the lookup. */
type ParamNamesOf<Id extends AdminDestinationId> = RouteParamNames<
  AdminPatternFor<Id> & string
>;

/**
 * A route addressed by one plain `:id` and nothing else. A section's record
 * page and fallback form must both use this shape, so `entityReturnPath` can
 * build either from the same id.
 *
 * Both directions are checked. A path with no parameter resolves to `never`,
 * which is assignable to `"id"`. Without the first check, `/admin/` passes and
 * builds a record link that names no record.
 */
export type AdminRecordDestinationId = {
  [Id in AdminDestinationId]: "id" extends ParamNamesOf<Id>
    ? ParamNamesOf<Id> extends "id"
      ? Id
      : never
    : never;
}[AdminDestinationId];

/** A route whose path carries no parameters, so its pattern is its URL. */
export type AdminStaticDestinationId = {
  [Id in AdminDestinationId]: [ParamNamesOf<Id>] extends [never] ? Id : never;
}[AdminDestinationId];

export type AdminPathParams<Id extends AdminDestinationId> = Record<
  RouteParamNames<AdminPatternFor<Id> & string>,
  string | number
>;

/** The record page path one record area declares, as a literal type. A
 * route table binds the record's tabs under it. */
export type RecordAreaPatterns<Area extends RecordAreaId> = {
  readonly detail: AdminPatternFor<
    RecordAreaIds<Area>["detail"] & AdminDestinationId
  >;
};
