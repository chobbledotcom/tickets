// effects: pure
import * as v from "valibot";
import { BUSINESS_COST } from "#accounting/accounts.ts";
import { sortByName } from "#shared/name-order.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { paramOr, readSearchParams } from "#shared/validation/params.ts";
import type { NamedRecord } from "#types";

/** The one selected ledger scope. At most one filter is active. */
export type LedgerScope =
  | { kind: "all" }
  | { kind: "business_cost" }
  | ({ kind: "listing" } & NamedRecord)
  | ({ kind: "group" } & NamedRecord);

/** The accounts whose transfers the Ledger shows. */
export type TransferListScope =
  | { kind: "all" }
  | { kind: "business_cost" }
  | { ids: readonly number[]; kind: "listings" };

export const ALL_LEDGER_SCOPE: LedgerScope = { kind: "all" };
export const BUSINESS_COST_LEDGER_SCOPE: LedgerScope = {
  kind: BUSINESS_COST,
};

const LedgerIdSchema = v.object({
  group: paramOr(PositiveIntSchema, null),
  listing: paramOr(PositiveIntSchema, null),
  scope: paramOr(v.literal(BUSINESS_COST), null),
});

/** A valid id can select rows, but only a known option sets the scope. */
export const ledgerFilterId = (
  params: URLSearchParams,
  key: "listing" | "group",
): number | null => readSearchParams(params, LedgerIdSchema)[key];

const optionFromParam = (
  id: number | null,
  options: NamedRecord[],
): NamedRecord | undefined =>
  id === null ? undefined : options.find((option) => option.id === id);

export const readLedgerFilter = (params: URLSearchParams) => {
  const parsed = readSearchParams(params, LedgerIdSchema);
  return {
    fallback:
      parsed.scope === BUSINESS_COST
        ? BUSINESS_COST_LEDGER_SCOPE
        : ALL_LEDGER_SCOPE,
    groupId: parsed.group,
    listingId: parsed.listing,
  };
};

/** Resolve valid URL params to one scope. A valid listing wins, then a valid
 * group, then `scope=business_cost`, otherwise everything. */
export const resolveLedgerScope = (
  { listingId, groupId, fallback }: ReturnType<typeof readLedgerFilter>,
  { listings, groups }: { listings: NamedRecord[]; groups: NamedRecord[] },
): LedgerScope => {
  const listing = optionFromParam(listingId, listings);
  if (listing) return { ...listing, kind: "listing" };
  const group = optionFromParam(groupId, groups);
  return group ? { ...group, kind: "group" } : fallback;
};

/** The query parameter pair for a selected ledger scope, or null for all. */
export const ledgerScopeParam = (
  scope: LedgerScope,
): [string, string] | null => {
  switch (scope.kind) {
    case "all":
      return null;
    case "business_cost":
      return ["scope", BUSINESS_COST];
    case "listing":
      return ["listing", String(scope.id)];
    case "group":
      return ["group", String(scope.id)];
  }
};

/** Transfer-list scope for a selected ledger scope. An empty selected group
 * stays an empty listing list and fails closed. */
export const transferScopeForLedgerScope = (
  scope: LedgerScope,
  groupListingIds: number[],
): TransferListScope => {
  switch (scope.kind) {
    case "all":
      return { kind: "all" };
    case "business_cost":
      return { kind: "business_cost" };
    case "listing":
      return { ids: [scope.id], kind: "listings" };
    case "group":
      return { ids: groupListingIds, kind: "listings" };
  }
};

/** A group id→name map as the options a group picker offers, by name. */
export const groupScopeOptions = (names: Map<number, string>): NamedRecord[] =>
  sortByName([...names].map(([id, name]) => ({ id, name })));

export const ledgerScopeSelected = (
  current: LedgerScope,
  option: LedgerScope,
): boolean => {
  switch (option.kind) {
    case "all":
      return current.kind === "all";
    case "business_cost":
      return current.kind === "business_cost";
    case "listing":
      return current.kind === "listing" && current.id === option.id;
    case "group":
      return current.kind === "group" && current.id === option.id;
  }
};
