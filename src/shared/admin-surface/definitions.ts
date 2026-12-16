// effects: pure
/**
 * The shape of the admin surface declaration, and the fold that turns it into
 * the flat destination and segment maps every consumer reads.
 *
 * One area declares its own routes once. Its audience is the area default, so
 * a route only names a role when it differs from the rest of its area. The
 * segments an area serves derive from the patterns it declares. `segments`
 * lists only the extra ones an area serves without a page of its own.
 */

import { requiredMapValue } from "#fp";
import type { EnabledFeatures } from "#shared/admin-features.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import { firstOf } from "#shared/required-value.ts";
import type { AdminLevel } from "#types";

export interface AdminSurfaceContext {
  readonly adminLevel: AdminLevel;
  readonly builder: boolean;
  readonly domains: boolean;
  readonly enabledFeatures: EnabledFeatures;
  readonly isReadOnly: boolean;
  readonly storage: boolean;
  readonly support: boolean;
}

export type AdminAudience = readonly AdminLevel[];
export type AdminRouteIntent = "view" | "write-form";

/** How long read-only mode keeps a write open. `"always"` covers sign-in and
 * sign-out, which stay open while an update runs. `"read-only"` covers the
 * operations a working site cannot pause: they close in update mode. */
export type ReadOnlyWrite = "always" | "read-only";

export const OWNER_AUDIENCE = ["owner"] as const;

/** A write that read-only mode keeps open: an operation a working site
 * cannot pause. */
export const openInReadOnly = <Pattern extends string>(pattern: Pattern) =>
  ({ pattern, readOnlyWrite: "read-only" }) as const;

/** Areas that each serve one page, keyed by the page id they share. */
type OnePageAreas<
  Audience extends AdminAudience,
  Pages extends Readonly<Record<string, string>>,
> = {
  readonly [Id in keyof Pages]: {
    readonly audience: Audience;
    readonly view: { readonly [Page in Id]: Pages[Id] };
  };
};

const onePageArea = (
  audience: AdminAudience,
  [id, pattern]: [string, string],
): [string, { audience: AdminAudience; view: Record<string, string> }] => {
  const view = { [id]: pattern };
  return [id, { audience, view }];
};

/** Declare one area per page for pages that share an audience. */
export const onePageAreas = <
  const Audience extends AdminAudience,
  const Pages extends Readonly<Record<string, string>>,
>(
  audience: Audience,
  pages: Pages,
): OnePageAreas<Audience, Pages> => {
  const areas = Object.entries(pages).map(bindFirst(onePageArea)(audience));
  return Object.fromEntries(areas) as OnePageAreas<Audience, Pages>;
};

export const featureVisible =
  (feature: keyof EnabledFeatures): ((ctx: AdminSurfaceContext) => boolean) =>
  (ctx: AdminSurfaceContext): boolean =>
    ctx.enabledFeatures[feature];

/** A route: its pattern alone, or an object that differs from its area. The
 * object names a role of its own, the page a save lands on, or a GET or write
 * that read-only mode keeps serving. */
export type AdminDestinationSpec =
  | string
  | {
      /** Override the list landing for a generated CRUD save at this route.
       * A landing can name at most one record parameter. */
      readonly afterSave?: string;
      readonly audience?: AdminAudience;
      readonly pattern: string;
      readonly readOnlyGet?: true;
      readonly readOnlyWrite?: ReadOnlyWrite;
    };

type AdminRouteGroup = Readonly<Record<string, AdminDestinationSpec>>;

/** The audience and extra segments every area with routes declares. */
export type AdminAreaBase = {
  readonly audience: AdminAudience;
  readonly segments?: readonly string[];
};

/** An area serving pages. Declaring a route requires declaring who reaches it. */
type AdminAreaWithRoutes = AdminAreaBase & {
  readonly view?: AdminRouteGroup;
  readonly write?: AdminRouteGroup;
};

/** An area whose routes have no page of their own, such as a POST endpoint. */
type AdminAreaWithoutRoutes = { readonly segments: readonly string[] };

export type AdminAreaSpec = AdminAreaWithRoutes | AdminAreaWithoutRoutes;
export type AdminAreasSpec = Readonly<Record<string, AdminAreaSpec>>;

export type AdminDestinationDef = {
  /** Override the list landing for a generated CRUD save at this route. */
  readonly afterSave?: string;
  readonly area: string;
  readonly audience: AdminAudience;
  readonly id: string;
  /** The GET this write route serves is not a form: read-only mode keeps
   * serving it instead of redirecting it. */
  readonly readOnlyGet?: true;
  /** The POST stays open in read-only mode. Its GET page stays open too. */
  readonly readOnlyWrite?: ReadOnlyWrite;
  readonly intent: AdminRouteIntent;
  readonly pattern: string;
};

/** The `/admin/<segment>` part of a path, or "" for `/admin` itself. */
export const adminPathSegment = (path: string): string =>
  path.split("/")[2] ?? "";

const groupDestinations = (
  area: string,
  areaAudience: AdminAudience,
  intent: AdminRouteIntent,
  group: AdminRouteGroup | undefined,
): AdminDestinationDef[] =>
  Object.entries(group ?? {}).map(([id, spec]) => {
    const object = typeof spec === "string" ? { pattern: spec } : spec;
    return {
      area,
      audience: object.audience ?? areaAudience,
      id,
      ...(object.afterSave === undefined
        ? {}
        : { afterSave: object.afterSave }),
      ...(object.readOnlyGet === true ? { readOnlyGet: true } : {}),
      ...(object.readOnlyWrite === undefined
        ? {}
        : { readOnlyWrite: object.readOnlyWrite }),
      intent,
      pattern: object.pattern,
    };
  });

/** Refuse a landing that no route declares or that needs more than the one
 * saved record. A landing can come from an area declared later. */
const validateAfterSave = (
  destinations: Readonly<Record<string, AdminDestinationDef>>,
): void => {
  for (const { id, afterSave: landingId } of Object.values(destinations)) {
    if (landingId === undefined) continue;
    const landing = destinations[landingId];
    if (landing === undefined) {
      throw new Error(
        `Admin route "${id}" saves to "${landingId}", which no route declares`,
      );
    }
    // One saved record fills one parameter. A landing that names two takes
    // the same id twice, and that path serves no page.
    if ((landing.pattern.match(/:\w+/g) ?? []).length > 1) {
      throw new Error(
        `Admin route "${id}" saves to "${landingId}", which names more ` +
          "than one record",
      );
    }
  }
};

export type FoldedAdminSurface = {
  readonly areas: Readonly<Record<string, readonly string[]>>;
  readonly byPattern: Readonly<Record<string, AdminDestinationDef>>;
  readonly destinations: Readonly<Record<string, AdminDestinationDef>>;
};

const foldArea = (
  areaId: string,
  area: AdminAreaSpec,
): {
  destinations: AdminDestinationDef[];
  segments: readonly string[];
} => {
  const declaredSegments = area.segments ?? [];
  if (!("audience" in area)) {
    return { destinations: [], segments: declaredSegments };
  }
  const areaDestinations = [
    ...groupDestinations(areaId, area.audience, "view", area.view),
    ...groupDestinations(areaId, area.audience, "write-form", area.write),
  ];
  return {
    destinations: areaDestinations,
    segments: [
      ...new Set([
        ...areaDestinations.map((one) => adminPathSegment(one.pattern)),
        ...declaredSegments,
      ]),
    ],
  };
};

const assertUniqueDestinations = (
  allDestinations: readonly AdminDestinationDef[],
): void => {
  const byId = Map.groupBy(allDestinations, (destination) => destination.id);
  const byPat = Map.groupBy(
    allDestinations,
    (destination) => destination.pattern,
  );
  for (const destination of allDestinations) {
    // Allowing two areas to claim one id leaves the loser silently
    // unreachable and points every link at the winner.
    const [claimed] = firstOf(
      requiredMapValue(byId, destination.id),
      "grouped destination id is empty",
    );
    if (claimed !== destination) {
      throw new Error(
        `Admin route "${destination.id}" is declared by both ` +
          `"${claimed.area}" and "${destination.area}"`,
      );
    }
    // Allowing two ids at one path gives the page two audiences, and path
    // lookups pick whichever was declared second.
    const [sharing] = firstOf(
      requiredMapValue(byPat, destination.pattern),
      "grouped destination pattern is empty",
    );
    if (sharing !== destination) {
      throw new Error(
        `Admin path "${destination.pattern}" is declared by both ` +
          `"${sharing.id}" and "${destination.id}"`,
      );
    }
  }
};

/**
 * Fold the declaration into the flat maps consumers read: every destination by
 * id, and every area's segments. Runs once at module load over pure data.
 */
export const foldAdminAreas = (spec: AdminAreasSpec): FoldedAdminSurface => {
  const folded = Object.entries(spec).map(
    ([areaId, area]) => [areaId, foldArea(areaId, area)] as const,
  );
  const allDestinations = folded.flatMap(([, area]) => area.destinations);
  assertUniqueDestinations(allDestinations);

  const areas = Object.fromEntries(
    folded.map(([areaId, area]) => [areaId, area.segments]),
  );
  const destinations = Object.fromEntries(
    allDestinations.map((destination) => [destination.id, destination]),
  );
  const byPattern = Object.fromEntries(
    allDestinations.map((destination) => [destination.pattern, destination]),
  );

  validateAfterSave(destinations);
  return { areas, byPattern, destinations };
};

/** A gate's two audience spellings: one required role, or a role list. */
export type GateAudience = {
  role: AdminLevel | undefined;
  roles: readonly AdminLevel[] | undefined;
};

export const ownerOnlyAudience = ({ role, roles }: GateAudience): boolean =>
  role === "owner" ||
  (roles !== undefined && roles.length === 1 && roles[0] === "owner");
