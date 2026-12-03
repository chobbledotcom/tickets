/** The names of groups, read by id. */

import { namesByIds } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";

/** The names of the groups with these ids. An id with no row is absent. */
export const getGroupNamesByIds = namesByIds(tables.groups);
