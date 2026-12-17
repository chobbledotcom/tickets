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

import { associateBy } from "@std/collections/associate-by";
import type { SiteFeature, SiteFeatures } from "#shared/admin-features.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import { firstDuplicateOrNull } from "#shared/seen-before.ts";
import type { AdminLevel } from "#types";

export interface AdminSurfaceContext {
  readonly adminLevel: AdminLevel;
  readonly features: SiteFeatures;
  readonly isReadOnly: boolean;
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

/** A route: a bare pattern, or an object overriding its area. The object can
 *  name its own role, a site feature, a save landing, or read-only rules. */
export type AdminDestinationSpec =
  | string
  | {
      /** Override the list landing for a generated CRUD save at this route.
       * A landing can name at most one record parameter. */
      readonly afterSave?: string;
      readonly audience?: AdminAudience;
      /** Site feature or host capability that must be on for this route to serve. */
      readonly feature?: SiteFeature;
      readonly pattern: string;
      readonly readOnlyGet?: true;
      readonly readOnlyWrite?: ReadOnlyWrite;
    };

type AdminRouteGroup = Readonly<Record<string, AdminDestinationSpec>>;

/** The audience, optional feature, and extra segments every area with routes
 *  declares. */
export type AdminAreaBase = {
  readonly audience: AdminAudience;
  /** Site feature or host capability that must be on for routes in this area to serve. */
  readonly feature?: SiteFeature;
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
  /** Site features and host capabilities that must all be on for this route to serve. */
  readonly features?: readonly SiteFeature[];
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

const mergeFeatures = (
  areaFeature: SiteFeature | undefined,
  routeFeature: SiteFeature | undefined,
): readonly SiteFeature[] | undefined => {
  const combined = [
    ...new Set(
      [areaFeature, routeFeature].filter(
        (feature): feature is SiteFeature => feature !== undefined,
      ),
    ),
  ];
  return combined.length === 0 ? undefined : combined;
};

const destinationOptions = (
  object: Exclude<AdminDestinationSpec, string>,
  areaFeature: SiteFeature | undefined,
): Pick<
  AdminDestinationDef,
  "afterSave" | "features" | "readOnlyGet" | "readOnlyWrite"
> => {
  const features = mergeFeatures(areaFeature, object.feature);
  return {
    ...(object.afterSave === undefined ? {} : { afterSave: object.afterSave }),
    ...(features === undefined ? {} : { features }),
    ...(object.readOnlyGet === true ? { readOnlyGet: true } : {}),
    ...(object.readOnlyWrite === undefined
      ? {}
      : { readOnlyWrite: object.readOnlyWrite }),
  };
};

const groupDestinations = (
  area: string,
  areaAudience: AdminAudience,
  areaFeature: SiteFeature | undefined,
  intent: AdminRouteIntent,
  group: AdminRouteGroup | undefined,
): AdminDestinationDef[] =>
  Object.entries(group ?? {}).map(([id, spec]) => {
    const object = typeof spec === "string" ? { pattern: spec } : spec;
    return {
      area,
      audience: object.audience ?? areaAudience,
      id,
      ...destinationOptions(object, areaFeature),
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
    ...groupDestinations(
      areaId,
      area.audience,
      area.feature,
      "view",
      area.view,
    ),
    ...groupDestinations(
      areaId,
      area.audience,
      area.feature,
      "write-form",
      area.write,
    ),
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
  // Two areas that claim one id leave the loser unreachable and point every
  // link at the winner.
  const duplicateId = firstDuplicateOrNull(
    allDestinations,
    (destination) => destination.id,
  );
  if (duplicateId !== null) {
    throw new Error(
      `Admin route "${duplicateId.item.id}" is declared by both ` +
        `"${duplicateId.first.area}" and "${duplicateId.item.area}"`,
    );
  }
  // Two ids at one path give the page two audiences, and path lookups pick
  // whichever was declared second.
  const duplicatePattern = firstDuplicateOrNull(
    allDestinations,
    (destination) => destination.pattern,
  );
  if (duplicatePattern !== null) {
    throw new Error(
      `Admin path "${duplicatePattern.item.pattern}" is declared by both ` +
        `"${duplicatePattern.first.id}" and "${duplicatePattern.item.id}"`,
    );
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
  const destinations = associateBy(
    allDestinations,
    (destination) => destination.id,
  );
  const byPattern = associateBy(
    allDestinations,
    (destination) => destination.pattern,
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
