/** The ledger's shared entry hrefs: the admin tables link with them and the
 * POST handlers redirect with them, so both spellings must stay one. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  ledgerEntryAddHref,
  ledgerEntryEditHref,
  listingLedgerHref,
  serviceCostLedgerHref,
} from "#shared/ledger-links.ts";

describe("ledger links", () => {
  it("the edit form href carries the transfer id and encoded return URL", () => {
    // The ledger table cell shape (was inline in the ledger template).
    expect(ledgerEntryEditHref(42, "/admin/ledger/statement/7")).toBe(
      "/admin/ledger/entries/42/edit?return_url=%2Fadmin%2Fledger%2Fstatement%2F7",
    );
  });

  it("the add form href names the account's type and id", () => {
    // The entry POST redirect shape (was inline in the entries route).
    expect(
      ledgerEntryAddHref({ id: "9", type: "revenue" }, "/admin/ledger"),
    ).toBe("/admin/ledger/revenue/9/add?return_url=%2Fadmin%2Fledger");
  });

  it("the full-ledger href scopes to one listing", () => {
    expect(listingLedgerHref(5)).toBe("/admin/ledger?listing=5");
  });

  it("the service cost ledger href follows the listing state", () => {
    expect(serviceCostLedgerHref(11, null, false)).toBe(
      "/admin/ledger/business_cost/11",
    );
    expect(serviceCostLedgerHref(11, 5, true)).toBe("/admin/ledger?listing=5");
    expect(serviceCostLedgerHref(11, 5, false)).toBe("/admin/ledger/cost/5");
  });
});
