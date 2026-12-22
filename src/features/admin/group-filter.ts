import type { FillableRead } from "#db/fill-together.ts";
import { groupListings } from "#db/groups/table.ts";
import { ledgerFilterId } from "#shared/ledger-scope.ts";

type LoadWithLinks<T> = (links: FillableRead[]) => Promise<T>;

/** Read the candidate group's members with the choices. Only a group in the
 * returned choices can restrict the results. */
export const withGroupMembersById = <T>(
  groupId: number | null,
  load: LoadWithLinks<T>,
): Promise<T> =>
  groupId === null ? load([]) : groupListings.withLinks([groupId], load);

export const withGroupMembers = <T>(
  params: URLSearchParams,
  load: LoadWithLinks<T>,
) => withGroupMembersById(ledgerFilterId(params, "group"), load);
