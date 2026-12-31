// effects: pure
/**
 * The route-surface facts of an admin record: which admin destinations own its
 * list, detail, and delete pages, and the JSON audiences those pages declare.
 */

import type {
  AdminDestinationId,
  RecordAreaId,
} from "#shared/admin-surface/ids.ts";
import {
  adminDestination,
  recordAreaIds,
} from "#shared/admin-surface/index.ts";
import type { AdminLevel } from "#types";

/** The route facts a record serves its audience from. */
export type RecordSurface = {
  /** The route that sets the delete audience, even without an HTML delete page. */
  readonly deleteDestination: AdminDestinationId;
  /** The record's own page. A record without one has no Edit tab. */
  readonly detail?: AdminDestinationId;
  /** The page route whose declaration gives the record its audience. */
  readonly list: AdminDestinationId;
};

/** The route facts of a record: the ids its area declares, or the ids a
 * record outside a record area names itself. */
export const recordSurfaceOf = (
  surface: RecordAreaId | RecordSurface,
): RecordSurface => {
  if (typeof surface !== "string") return surface;
  const ids = recordAreaIds(surface);
  return { deleteDestination: ids.remove, detail: ids.detail, list: ids.list };
};

/** The JSON audience the page route for one destination declares. The surface
 * table is the only place a role is written down, so neither door can name a
 * policy of its own. */
export const jsonAudienceFor = (
  id: AdminDestinationId,
): readonly AdminLevel[] => adminDestination(id).audience;

/** The record page and the delete page of a record that a record area
 * declares. A record outside a record area has no such page. */
export const recordPageIds = (
  record: RecordSurface,
): {
  deleteDestination: AdminDestinationId;
  destination: AdminDestinationId;
} => {
  if (record.detail === undefined) {
    throw new Error(`The record for ${record.list} declares no record page`);
  }
  return {
    deleteDestination: record.deleteDestination,
    destination: record.detail,
  };
};
