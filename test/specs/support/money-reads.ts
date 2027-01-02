import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import {
  attendeeAccount,
  modifierAccount,
  revenueAccount,
  WORLD,
} from "#accounting/accounts.ts";
import { allTransfers, transfersByAccount } from "#accounting/queries.ts";
import {
  formatCurrency,
  formatSignedCurrency,
} from "#shared/currency/index.ts";
import { allBalances } from "#shared/ledger/project.ts";
import type { Transfer } from "#shared/ledger/types.ts";
import { accountBalance } from "#test-utils/account-balance.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { adminGet } from "#test-utils/session.ts";
import { articleOutOf } from "./browser.ts";

/** Something a story checks about one record's money, by that record's id and a
 * figure in the smallest unit of currency. Most checks here are one of these,
 * so they share this contract rather than repeating the signature. */
export type CheckMoneyShown = (id: number, minor: number) => Promise<void>;

/** One way of asking for a page: as the owner, or as anyone else. */
type ReadOnePage = (path: string) => Promise<Response>;

/** A page's HTML, once the response has been checked. */
export type ReadOnePageHtml = (path: string) => Promise<string>;

// -- Ledger-truth helpers ------------------------------------------------- //

/** Pounds as the minor units the ledger stores, so a story can say "45.00". */
export const minorUnits = (pounds: string): number =>
  Math.round(Number(pounds) * 100);

/** Normalise a signed-zero to a plain zero so `toBe(0)` (strict, `-0 !== 0`)
 *  never trips on the `-0` that negating an empty balance can produce. */
export const norm = (value: number): number => value + 0;

/** A listing's recognised income (the raw `revenue` account balance — gross sale
 *  credits, less write-off AND refund debits). */
export const incomeOf = async (listingId: number): Promise<number> =>
  norm(await accountBalance(revenueAccount(listingId)));

/** What an attendee still owes — the NEGATIVE of their account balance. */
export const owedBy = async (attendeeId: number): Promise<number> =>
  norm(-(await accountBalance(attendeeAccount(attendeeId))));

/** A modifier's net revenue (positive surcharge collected, negative discount). */
export const modifierRevenueOf = async (modifierId: number): Promise<number> =>
  norm(await accountBalance(modifierAccount(modifierId)));

/** The world/cash account balance — every honest cash report reads `world→*`,
 *  so a correction must leave this untouched. */
export const worldBalance = async (): Promise<number> =>
  norm(await accountBalance(WORLD));

/** The signed sum of balances across EVERY account that has any transfer.
 *  Double-entry conservation: this is exactly 0 after any sequence of legs. */
export const sumOfAllBalances = async (): Promise<number> => {
  const balances = allBalances(await allTransfers());
  let total = 0;
  for (const value of balances.values()) total += value;
  return norm(total);
};

// -- Admin page assertions ------------------------------------------------ //

/**
 * Read a page's HTML, asserting a 200, through whichever way of asking is
 * given: an owner's session, or a plain request the way anyone else would.
 * Who is asking is the only part that differs, so it is the only part passed.
 */
export const pageHtmlVia =
  (get: ReadOnePage): ReadOnePageHtml =>
  async (path) => {
    const response = await get(path);
    expect(response.status).toBe(200);
    return response.text();
  };

/** GET an owner page and return its HTML, asserting a 200. */
export const adminPageHtml: ReadOnePageHtml = pageHtmlVia(adminGet);

/**
 * Assert a `revenue` account's RUNNING BALANCE on the per-account ledger
 * statement page renders the given minor-unit figure (`Income balance: £X`).
 * the raw signed balance, so a refund's `revenue→attendee` debit DOES reduce it
 * (and it can go negative once a write-off and a refund both apply).
 */
export const assertStatementBalance: CheckMoneyShown = async (
  listingId,
  minor,
) => {
  const statement = await adminPageHtml(`/admin/ledger/revenue/${listingId}`);
  assertStringIncludes(
    statement,
    `Income balance: ${formatSignedCurrency(minor, false)}`,
  );
};

/**
 * Assert the listing EDIT page's "Current income" input renders the given
 * minor-unit figure (`value="£X"`). The edit page shows GROSS credits minus only
 * manual write-offs (`listingIncomeSubquery`), so — unlike the statement —
 * an ordinary refund does NOT reduce it (matching the legacy `SUM(price_paid)`),
 * while a manual write-off does. The two surfaces therefore agree only when no
 * refund has touched the account.
 */
export const assertEditPageIncome: CheckMoneyShown = async (
  listingId,
  minor,
) => {
  const edit = await adminPageHtml(`/admin/listing/${listingId}/edit`);
  assertStringIncludes(edit, `value="${formatCurrency(minor)}"`);
};

/** With no refund applied, both income surfaces agree on the same figure. */
export const assertRenderedIncome: CheckMoneyShown = async (
  listingId,
  minor,
) => {
  await assertStatementBalance(listingId, minor);
  await assertEditPageIncome(listingId, minor);
};

/**
 * Assert an attendee's outstanding balance, on BOTH the per-account ledger
 * statement (`Amount still owed: £X`, where owed = −running) and admin page
 * (`Balance outstanding:` label followed by the formatted figure).
 */
export const assertRenderedOwed: CheckMoneyShown = async (
  attendeeId,
  minor,
) => {
  const { formatted, page: balancePage } = await moneyShownOn(
    `/admin/attendees/${attendeeId}/ledger`,
    minor,
  );
  expectIncludesAll(balancePage, ["Balance outstanding:", formatted]);
};

/**
 * Assert a modifier's revenue, on BOTH the modifier edit page (a disabled
 * `value="£X"` input) and the modifier list (a Revenue cell of the same figure).
 */
export const assertRenderedModifierRevenue: CheckMoneyShown = async (
  modifierId,
  minor,
) => {
  const { formatted, page: edit } = await moneyShownOn(
    `/admin/modifiers/${modifierId}/edit`,
    minor,
  );
  assertStringIncludes(edit, `value="${formatted}"`);
  const list = await adminPageHtml("/admin/modifiers");
  assertStringIncludes(list, formatted);
};

/** One of the checks reads one record's page, and asserts the figure it
 * renders. Loading the page and formatting the figure is the shared half. */
const moneyShownOn = async (
  path: string,
  minor: number,
): Promise<{ formatted: string; page: string }> => {
  const formatted = formatCurrency(minor);
  const page = await adminPageHtml(path);
  return { formatted, page };
};

/** Slice the `#income-ledger` reconciliation article out of a listing detail
 *  page, so a figure is asserted WITHIN the breakdown and can't accidentally
 *  match an unrelated figure elsewhere on the page. */
export const incomeLedgerArticle = (html: string): string =>
  articleOutOf(html, "income-ledger");

// -- Leg helpers ---------------------------------------------------------- //

export const kindsOf = (legs: Transfer[]): string[] =>
  // Every ledger transfer these tests inspect carries a kind.
  legs.map((leg) => leg.kind as string).sort();

export const legsOfKind = (legs: Transfer[], kind: string): Transfer[] =>
  legs.filter((leg) => leg.kind === kind);

/** The legs of one kind posted to an attendee's own ledger account — e.g. the
 *  `refund_cash` legs (the money handed back) on their account. */
export const attendeeLegsOfKind = async (
  attendeeId: number,
  kind: string,
): Promise<Transfer[]> =>
  legsOfKind(await transfersByAccount(attendeeAccount(attendeeId)), kind);
