import { knownPart, type PagePart } from "#db/fill-together.ts";
import { groupListings } from "#db/groups/table.ts";
import { ledgerFilterId } from "#shared/ledger-scope.ts";

/** Read the candidate group's members with the choices. Only a group in the
 * returned choices can restrict the results. */
export const groupMembersPartById = (
  groupId: number | null,
): PagePart<number[]> =>
  groupId === null ? knownPart([]) : groupListings.idsPart(groupId);

export const groupMembersPart = (params: URLSearchParams): PagePart<number[]> =>
  groupMembersPartById(ledgerFilterId(params, "group"));
