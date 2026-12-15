// effects: pure
import { BUSINESS_COST } from "#accounting/accounts.ts";
import { sortByName } from "#shared/name-order.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import type { NamedRecord } from "#types";

/** The one selected ledger scope. At most one filter is active. */
export type LedgerScope =
  | { kind: "all" }
  | { kind: "business_cost" }
  | ({ kind: "listing" } & NamedRecord)
  | ({ kind: "group" } & NamedRecord);

/** The account scope accepted by `visibleTransfers`. */
export type TransferListScope =
  | { kind: "all" }
  | { kind: "business_cost" }
  | { ids: readonly number[]; kind: "listings" };

export const ALL_LEDGER_SCOPE: LedgerScope = { kind: "all" };
export const BUSINESS_COST_LEDGER_SCOPE: LedgerScope = {
  kind: BUSINESS_COST,
};

const optionFromParam = (
  params: URLSearchParams,
  key: string,
  options: NamedRecord[],
): NamedRecord | undefined => {
  const raw = params.get(key);
  const id = raw === null ? null : parsePositiveInt(raw);
  return id === null ? undefined : options.find((option) => option.id === id);
};

/** Resolve valid URL params to one scope. A valid listing wins, then a valid
 * group, then `scope=business_cost`, otherwise everything. */
export const resolveLedgerScope = (
  params: URLSearchParams,
  listings: NamedRecord[],
  groups: NamedRecord[],
): LedgerScope => {
  const listing = optionFromParam(params, "listing", listings);
  if (listing) return { ...listing, kind: "listing" };
  const group = optionFromParam(params, "group", groups);
  if (group) return { ...group, kind: "group" };
  return params.get("scope") === BUSINESS_COST
    ? BUSINESS_COST_LEDGER_SCOPE
    : ALL_LEDGER_SCOPE;
};

/** Replace the scope part of a ledger query string without touching its other
 * filters. */
export const setLedgerScopeParam = (
  params: URLSearchParams,
  scope: LedgerScope,
): void => {
  params.delete("listing");
  params.delete("group");
  params.delete("scope");
  switch (scope.kind) {
    case "all":
      return;
    case "business_cost":
      params.set("scope", BUSINESS_COST);
      return;
    case "listing":
      params.set("listing", String(scope.id));
      return;
    case "group":
      params.set("group", String(scope.id));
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
