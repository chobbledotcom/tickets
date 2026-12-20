import type { FillableRead } from "#db/fill-together.ts";
import { groupListings } from "#db/groups/table.ts";
import { ledgerFilterId } from "#shared/ledger-scope.ts";

/** Read the candidate group's members with the choices. Only a group in the
 * returned choices can restrict the results. */
export const withGroupMembers = <T>(
  params: URLSearchParams,
  load: (links: FillableRead[]) => Promise<T>,
): Promise<T> => {
  const id = ledgerFilterId(params, "group");
  return id === null ? load([]) : groupListings.withLinks([id], load);
};
