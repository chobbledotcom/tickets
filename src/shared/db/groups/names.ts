/** The names of groups, read by id. */

import { getGroupsByIds } from "#db/groups.ts";

/** The names of the groups with these ids. An id with no row is absent. */
export const getGroupNamesByIds = async (
  ids: readonly number[],
): Promise<Map<number, string>> =>
  new Map(
    [...(await getGroupsByIds(ids))].map(([id, group]) => [id, group.name]),
  );
