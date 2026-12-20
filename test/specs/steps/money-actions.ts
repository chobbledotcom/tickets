import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import {
  attendeeAccount,
  BOOKING_FEE_INCOME,
  revenueAccount,
} from "#accounting/accounts.ts";
import { transfersByAccount } from "#accounting/queries.ts";
import { t } from "#i18n";
import { leaveEvidencePage } from "#scripts/specs/evidence/pages.ts";
import { formatSignedCurrency } from "#shared/currency.ts";
import { scenarioBrowser } from "#test/specs/support/browser.ts";
import { expectInlineError } from "#test/specs/support/flash.ts";
import { listingIdNamed } from "#test/specs/support/listings.ts";
import {
  askForRefund,
  bookFreePlace,
  buyOnePlace,
  correctIncomeTo,
  minorUnits,
  sellPlacesAt,
  timesProviderWasAsked,
} from "#test/specs/support/money.ts";
import { withStripeSuccess } from "#test/specs/support/money-drivers.ts";
import {
  adminPageHtml,
  incomeLedgerArticle,
  incomeOf,
  kindsOf,
  legsOfKind,
  owedBy,
  sumOfAllBalances,
  worldBalance,
} from "#test/specs/support/money-reads.ts";
import { type TicketsWorld, theBooking } from "#test/specs/support/world.ts";
import { accountBalance } from "#test-utils/account-balance.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import { singleItem } from "#test-utils/factories.ts";

const FREE_MEETUP = "Free Meetup";
const SHOW = "Show";
const REPEAT = "Repeat";
const RECONCILED = "Reconciled";

/** The amount shown on one row of the money breakdown, found by that row's own
 * label — so a figure belonging to a different row can never satisfy a check. */
const breakdownRowAmount = (breakdown: string, label: string): string => {
  const row = breakdown.match(
    new RegExp(
      `<th[^>]*>(?:<strong>)?${label}(?:</strong>)?</th>\\s*<td[^>]*>(?:<strong>)?([^<]*)`,
    ),
  );
  if (!row) throw new Error(`the breakdown has no ${label} row`);
  return row[1]!;
};

When(
  "a customer books a free Free Meetup place",
  async function (this: TicketsWorld): Promise<void> {
    const listing = await sellPlacesAt(this, FREE_MEETUP, "0.00");
    await bookFreePlace(this, listing, "Free Guest", "free@example.com");
    // The listing's own page, where the place taken and the money taken sit
    // side by side: a headcount with nothing charged for it.
    leaveEvidencePage(
      this,
      ["free-headcount-no-money"],
      `/admin/listing/${listing.id}`,
    );
  },
);

Then(
  "no money is recorded for the booking",
  async function (this: TicketsWorld): Promise<void> {
    expect(await owedBy(theBooking(this))).toBe(0);
    expect(
      (await transfersByAccount(attendeeAccount(theBooking(this)))).length,
    ).toBe(0);
    expect(await incomeOf(listingIdNamed(this, FREE_MEETUP))).toBe(0);
  },
);

Then("no booking fee is recorded", async (): Promise<void> => {
  expect(await accountBalance(BOOKING_FEE_INCOME)).toBe(0);
  expect(await worldBalance()).toBe(0);
  expect(await sumOfAllBalances()).toBe(0);
});

/** One customer buys one place, whatever the story calls the listing. The
 * premise is checked here: the sale counted, so what a later step reads means
 * something. */
Given(
  "a customer paid {word} for a {word} place",
  async function (
    this: TicketsWorld,
    price: string,
    listing: string,
  ): Promise<void> {
    await buyOnePlace(this, listing, price, `${listing} Buyer`);
    expect(await incomeOf(listingIdNamed(this, listing))).toBe(
      minorUnits(price),
    );
  },
);

When(
  "the organiser asks for a refund and the provider turns it down",
  function (this: TicketsWorld): Promise<void> {
    return askForRefund(this, false);
  },
);

Then(
  "the organiser is told the refund failed and shown what needs attention",
  async function (this: TicketsWorld): Promise<void> {
    const browser = scenarioBrowser(this);
    expectInlineError(browser, t("error.refund_failed"), 502);
    assertStringIncludes(browser.pageText, "Refunds needing attention");
    expect(timesProviderWasAsked(this)).toBe(1);
  },
);

Then(
  "the Show has still earned 45.00 and no money was handed back",
  async function (this: TicketsWorld): Promise<void> {
    expect(await incomeOf(listingIdNamed(this, SHOW))).toBe(4500);
    expect(await owedBy(theBooking(this))).toBe(0);
    const legs = await transfersByAccount(attendeeAccount(theBooking(this)));
    expect(legsOfKind(legs, "refund_cash").length).toBe(0);
    expect(kindsOf(legs)).toEqual(["payment", "sale"]);
    expect(await sumOfAllBalances()).toBe(0);
  },
);

When(
  "the same payment message arrives again",
  async function (this: TicketsWorld): Promise<void> {
    const listingId = listingIdNamed(this, REPEAT);
    // An already-handled payment is a no-op, so the page just renders again.
    await withStripeSuccess(
      {
        email: "repeat.buyer@example.com",
        items: singleItem(listingId, 1, 6000),
        name: "Repeat Buyer",
        paymentIntent: "pi_repeat",
        sessionId: "cs_repeat",
        total: 6000,
      },
      async (replay) => {
        await replay.body?.cancel();
      },
    );
  },
);

Then(
  "there is still one booking and one sale",
  async function (this: TicketsWorld): Promise<void> {
    expect((await getAttendeesRaw(listingIdNamed(this, REPEAT))).length).toBe(
      1,
    );
    expect(
      kindsOf(await transfersByAccount(attendeeAccount(theBooking(this)))),
    ).toEqual(["payment", "sale"]);
    expect(await sumOfAllBalances()).toBe(0);
  },
);

When(
  "the organiser sets the Repeat income to 40.00 twice",
  async function (this: TicketsWorld): Promise<void> {
    const listingId = listingIdNamed(this, REPEAT);
    await correctIncomeTo(this, listingId, "40.00");
    await correctIncomeTo(this, listingId, "40.00");
  },
);

Then(
  "the Repeat has earned 40.00 from a single correction",
  async function (this: TicketsWorld): Promise<void> {
    const listingId = listingIdNamed(this, REPEAT);
    expect(await incomeOf(listingId)).toBe(4000);
    // The second save works out a change of nothing, so it records nothing.
    const corrections = legsOfKind(
      await transfersByAccount(revenueAccount(listingId)),
      "adjustment",
    );
    expect(corrections.length).toBe(1);
  },
);

Given(
  "the organiser corrected the Reconciled income to 40.00",
  function (this: TicketsWorld): Promise<void> {
    return correctIncomeTo(this, listingIdNamed(this, RECONCILED), "40.00");
  },
);

Then(
  "the Reconciled page breaks the money down line by line",
  async function (this: TicketsWorld): Promise<void> {
    const breakdown = incomeLedgerArticle(
      await adminPageHtml(`/admin/listing/${listingIdNamed(this, RECONCILED)}`),
    );
    assertStringIncludes(breakdown, "Money in and out");
    // Each figure is read from its own row: the 50.00 sale, the 10.00 taken off
    // by the correction, the 40.00 that leaves as earned income, the 50.00
    // handed back, and the 10.00 the listing is down overall.
    const amountOn = (label: string): string =>
      breakdownRowAmount(breakdown, label);
    expect(amountOn("Gross sales")).toBe(formatSignedCurrency(5000));
    expect(amountOn("Income corrections")).toBe(formatSignedCurrency(-1000));
    // The two subtotal rows drop a leading plus but keep a real minus.
    expect(amountOn("Total income earned")).toBe(
      formatSignedCurrency(4000, false),
    );
    expect(amountOn("Refunds")).toBe(formatSignedCurrency(-5000));
    expect(amountOn("Net after refunds and costs")).toBe(
      formatSignedCurrency(-1000, false),
    );
  },
);

Then(
  "the breakdown links to the Reconciled money record",
  async function (this: TicketsWorld): Promise<void> {
    const listingId = listingIdNamed(this, RECONCILED);
    assertStringIncludes(
      incomeLedgerArticle(await adminPageHtml(`/admin/listing/${listingId}`)),
      `/admin/ledger?listing=${listingId}`,
    );
  },
);
