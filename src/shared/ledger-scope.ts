// effects: pure
import { sortByName } from "#shared/name-order.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import type { NamedRecord } from "#types";

/** The one selected ledger scope. A listing and group cannot both be active. */
export type LedgerScope =
  | { kind: "all" }
  | ({ kind: "listing" } & NamedRecord)
  | ({ kind: "group" } & NamedRecord);

export const ALL_LEDGER_SCOPE: LedgerScope = { kind: "all" };

const optionFromParam = (
  params: URLSearchParams,
  key: string,
  options: NamedRecord[],
): NamedRecord | undefined => {
  const raw = params.get(key);
  const id = raw === null ? null : parsePositiveInt(raw);
  return id === null ? undefined : options.find((option) => option.id === id);
};

/** Resolve valid URL params to one scope. A valid listing wins. Otherwise a
 * valid group is used, including when the listing param was invalid. */
export const resolveLedgerScope = (
  params: URLSearchParams,
  listings: NamedRecord[],
  groups: NamedRecord[],
): LedgerScope => {
  const listing = optionFromParam(params, "listing", listings);
  if (listing) return { ...listing, kind: "listing" };
  const group = optionFromParam(params, "group", groups);
  return group ? { ...group, kind: "group" } : ALL_LEDGER_SCOPE;
};

/** Replace the scope part of a ledger query string without touching its other
 * filters. */
export const setLedgerScopeParam = (
  searchParams: URLSearchParams,
  scope: LedgerScope,
): void => {
  searchParams.delete("listing");
  searchParams.delete("group");
  switch (scope.kind) {
    case "all":
      return;
    case "listing":
      searchParams.set("listing", String(scope.id));
      return;
    case "group":
      searchParams.set("group", String(scope.id));
  }
};

/** Listing ids accepted by the transfer query. Null means every listing. An
 * empty selected group remains an empty array and therefore fails closed. */
export const listingIdsForLedgerScope = (
  scope: LedgerScope,
  groupListingIds: number[],
): number[] | null => {
  switch (scope.kind) {
    case "all":
      return null;
    case "listing":
      return [scope.id];
    case "group":
      return groupListingIds;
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
    case "listing":
      return current.kind === "listing" && current.id === option.id;
    case "group":
      return current.kind === "group" && current.id === option.id;
  }
};
