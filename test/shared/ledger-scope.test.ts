import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  ALL_LEDGER_SCOPE,
  BUSINESS_COST_LEDGER_SCOPE,
  groupScopeOptions,
  type LedgerScope,
  ledgerScopeSelected,
  resolveLedgerScope,
  setLedgerScopeParam,
  transferScopeForLedgerScope,
} from "#shared/ledger-scope.ts";

const listing: LedgerScope = { id: 1, kind: "listing", name: "Concert" };
const group: LedgerScope = { id: 2, kind: "group", name: "Weekend" };
const options = {
  groups: [{ id: 2, name: "Weekend" }],
  listings: [{ id: 1, name: "Concert" }],
};

describe("ledger scope", () => {
  it("resolves URL scope with listing, group, then business_cost precedence", () => {
    const resolve = (query: string) =>
      resolveLedgerScope(
        new URLSearchParams(query),
        options.listings,
        options.groups,
      );

    expect(resolve("listing=1&group=2&scope=business_cost")).toEqual(listing);
    expect(resolve("listing=999&group=2&scope=business_cost")).toEqual(group);
    expect(resolve("listing=bad&group=999&scope=business_cost")).toEqual(
      BUSINESS_COST_LEDGER_SCOPE,
    );
    expect(resolve("scope=business_cost")).toEqual(BUSINESS_COST_LEDGER_SCOPE);
    expect(resolve("scope=listing")).toEqual(ALL_LEDGER_SCOPE);
    expect(resolve("listing=bad&group=999")).toEqual(ALL_LEDGER_SCOPE);
    expect(resolve("")).toEqual(ALL_LEDGER_SCOPE);
  });

  it("writes exactly one scope parameter", () => {
    const write = (scope: LedgerScope): string => {
      const params = new URLSearchParams(
        "from=2026-06-01&listing=9&group=8&scope=business_cost",
      );
      setLedgerScopeParam(params, scope);
      return params.toString();
    };

    expect(write(ALL_LEDGER_SCOPE)).toBe("from=2026-06-01");
    expect(write(BUSINESS_COST_LEDGER_SCOPE)).toBe(
      "from=2026-06-01&scope=business_cost",
    );
    expect(write(listing)).toBe("from=2026-06-01&listing=1");
    expect(write(group)).toBe("from=2026-06-01&group=2");
  });

  it("maps each scope to its transfer list scope", () => {
    expect(transferScopeForLedgerScope(ALL_LEDGER_SCOPE, [3, 4])).toEqual({
      kind: "all",
    });
    expect(
      transferScopeForLedgerScope(BUSINESS_COST_LEDGER_SCOPE, [3, 4]),
    ).toEqual({ kind: "business_cost" });
    expect(transferScopeForLedgerScope(listing, [3, 4])).toEqual({
      ids: [1],
      kind: "listings",
    });
    expect(transferScopeForLedgerScope(group, [3, 4])).toEqual({
      ids: [3, 4],
      kind: "listings",
    });
    expect(transferScopeForLedgerScope(group, [])).toEqual({
      ids: [],
      kind: "listings",
    });
  });

  it("selects only an option with the same scope kind and id", () => {
    expect(ledgerScopeSelected(ALL_LEDGER_SCOPE, ALL_LEDGER_SCOPE)).toBe(true);
    expect(
      ledgerScopeSelected(
        BUSINESS_COST_LEDGER_SCOPE,
        BUSINESS_COST_LEDGER_SCOPE,
      ),
    ).toBe(true);
    expect(
      ledgerScopeSelected(ALL_LEDGER_SCOPE, BUSINESS_COST_LEDGER_SCOPE),
    ).toBe(false);
    expect(ledgerScopeSelected(listing, listing)).toBe(true);
    expect(ledgerScopeSelected(group, group)).toBe(true);
    expect(ledgerScopeSelected(group, listing)).toBe(false);
    expect(ledgerScopeSelected(listing, group)).toBe(false);
    expect(ledgerScopeSelected(listing, ALL_LEDGER_SCOPE)).toBe(false);
  });
});

describe("groupScopeOptions", () => {
  it("maps the names to options, by name", () => {
    const names = new Map([
      [9, "Weekend"],
      [3, "Autumn fair"],
    ]);
    expect(groupScopeOptions(names)).toEqual([
      { id: 3, name: "Autumn fair" },
      { id: 9, name: "Weekend" },
    ]);
  });

  it("answers no options for an empty map", () => {
    expect(groupScopeOptions(new Map())).toEqual([]);
  });
});
