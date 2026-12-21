import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { attendeeAccount, WRITEOFF } from "#accounting/accounts.ts";
import { formatCurrency } from "#shared/currency.ts";
import { addDays } from "#shared/dates.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import {
  bookingIdsOnListing,
  normalisedBookingPage,
  ticketTokenOfBooking,
} from "#test/specs/support/attendee-pages.ts";
import {
  askedQuestion,
  visitorBooksEachListingAnswering,
} from "#test/specs/support/buyer-questions.ts";
import { listingIdNamed } from "#test/specs/support/listings.ts";
import {
  bundleBookingField,
  duplicatePair,
  duplicatePairOnSlots,
  keptBookingRows,
  mergeChoices,
  mergeDeciding,
  mergeDuplicates,
  plainBookingField,
} from "#test/specs/support/merging.ts";
import { minorUnits } from "#test/specs/support/money.ts";
import {
  adminPageHtml,
  incomeOf,
  norm,
  owedBy,
  sumOfAllBalances,
} from "#test/specs/support/money-reads.ts";
import { dayFromToday } from "#test/specs/support/stays.ts";
import {
  requiredWorldValue,
  type TicketsWorld,
  theBooking,
  theListing,
} from "#test/specs/support/world.ts";
import { accountBalance } from "#test-utils/account-balance.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";

Given(
  "the same person paid twice for a {word} place",
  function (this: TicketsWorld, listing: string): Promise<void> {
    return duplicatePair(this, listing, { paid: true });
  },
);

Given(
  "the same person booked a free {word} place twice",
  function (this: TicketsWorld, listing: string): Promise<void> {
    return duplicatePair(this, listing, { paid: false });
  },
);

When(
  "the organiser merges them without saying what to do with the money",
  async function (this: TicketsWorld): Promise<void> {
    this.mergeRefusal = await mergeDuplicates(this);
  },
);

const expectMerged = (world: TicketsWorld, response: Response): void => {
  expectRedirectWithFlash(
    `/admin/attendees/${theBooking(world)}`,
    expect.stringContaining("Merged "),
  )(response);
};

When(
  "the organiser merges them and keeps it as credit for them",
  async function (this: TicketsWorld): Promise<void> {
    expectMerged(this, await mergeDuplicates(this, "credit"));
  },
);

When(
  "the organiser merges them and keeps the money",
  async function (this: TicketsWorld): Promise<void> {
    this.writeoffBefore = norm(await accountBalance(WRITEOFF));
    expectMerged(this, await mergeDuplicates(this, "writeoff"));
  },
);

When(
  "the organiser looks at merging them",
  async function (this: TicketsWorld): Promise<void> {
    this.mergePreviewHtml = (await mergeChoices(this)).html;
  },
);

Then(
  "the organiser is told a money decision is needed",
  async function (this: TicketsWorld): Promise<void> {
    await expectFormError(
      requiredWorldValue(this.mergeRefusal, "the merge refusal"),
      `Missing money decision for booking: Listing #${theListing(this)}`,
    );
  },
);

Then(
  "both bookings are still there, still counted",
  async function (this: TicketsWorld): Promise<void> {
    const listingId = theListing(this);
    // Nothing moved: both places still counted, and the books still balance.
    expect((await getAttendeesRaw(listingId)).length).toBe(2);
    expect(await incomeOf(listingId)).toBe(minorUnits("100.00"));
    expect(await sumOfAllBalances()).toBe(0);
  },
);

Then(
  "the {word} counts one place, at {word}",
  async function (
    this: TicketsWorld,
    _listing: string,
    amount: string,
  ): Promise<void> {
    expect(await incomeOf(theListing(this))).toBe(minorUnits(amount));
    // However the money was decided, none of it may appear or vanish.
    expect(await sumOfAllBalances()).toBe(0);
  },
);

Then(
  "the booking they keep holds {word} of credit",
  async function (this: TicketsWorld, amount: string): Promise<void> {
    // Credit reads as a negative amount owed: the site owes them.
    expect(await owedBy(theBooking(this))).toBe(-minorUnits(amount));
    expect(
      norm(
        await accountBalance(
          attendeeAccount(requiredWorldValue(this.duplicateId, "duplicate")),
        ),
      ),
    ).toBe(0);
  },
);

Then(
  "the credit is shown on their money page",
  async function (this: TicketsWorld): Promise<void> {
    const page = await adminPageHtml(
      `/admin/attendees/${theBooking(this)}/ledger`,
    );
    assertStringIncludes(page, formatCurrency(await owedBy(theBooking(this))));
  },
);

Then("the person is owed nothing", async function (this: TicketsWorld) {
  expect(await owedBy(theBooking(this))).toBe(0);
});

Then(
  "the extra {word} is written off",
  async function (this: TicketsWorld, amount: string): Promise<void> {
    const before = requiredWorldValue(this.writeoffBefore, "write-off before");
    expect(norm(await accountBalance(WRITEOFF))).toBe(
      before + minorUnits(amount),
    );
  },
);

Then(
  "they are not asked what to do with any money",
  function (this: TicketsWorld): void {
    const html = requiredWorldValue(this.mergePreviewHtml, "the merge page");
    // The conflicting booking is offered, but no money question comes with it.
    assertStringIncludes(html, 'name="booking');
    assert(!html.includes("merge-money-decision"));
    assert(!html.includes("Discarded payment"));
  },
);

Then(
  "merging leaves one booking and no money moved",
  async function (this: TicketsWorld): Promise<void> {
    expectMerged(this, await mergeDuplicates(this));
    const listingId = theListing(this);
    expect((await getAttendeesRaw(listingId)).length).toBe(1);
    expect(await incomeOf(listingId)).toBe(0);
    expect(await sumOfAllBalances()).toBe(0);
  },
);

Given(
  "the same person paid twice for a {word} place, the incoming booking holding {int} place(s) and the opened one {int}",
  function (
    this: TicketsWorld,
    listing: string,
    incoming: number,
    opened: number,
  ): Promise<void> {
    return duplicatePairOnSlots(
      this,
      listing,
      {
        source: [{ quantity: incoming }],
        target: [{ quantity: opened }],
      },
      { paid: true },
    );
  },
);

Given(
  "the same person paid twice for a {word} stay starting {int} days from now, the incoming booking holding {int} place(s) over {int} day(s) and the opened one {int} place(s) over {int} day(s)",
  function (
    this: TicketsWorld,
    listing: string,
    startsIn: number,
    incoming: number,
    incomingDays: number,
    opened: number,
    openedDays: number,
  ): Promise<void> {
    const start = parseDateStringOrThrow(
      dayFromToday(this, startsIn),
      "the stay's first day",
    );
    this.stayStartsOn = start;
    return duplicatePairOnSlots(
      this,
      listing,
      {
        source: [
          { date: start, durationDays: incomingDays, quantity: incoming },
        ],
        target: [{ date: start, durationDays: openedDays, quantity: opened }],
      },
      { daily: true, paid: true },
    );
  },
);

Given(
  "the same person booked a free {word} place twice, each booking holding a place inside a bundle and one on its own, the incoming booking holding {int} place(s) and the opened one {int}",
  function (
    this: TicketsWorld,
    listing: string,
    incoming: number,
    opened: number,
  ): Promise<void> {
    return duplicatePairOnSlots(this, listing, {
      source: [{ bundle: true, quantity: incoming }, { quantity: incoming }],
      target: [{ bundle: true, quantity: opened }, { quantity: opened }],
    });
  },
);

When(
  "the organiser merges them, keeping the incoming booking and the opened one's money as credit",
  async function (this: TicketsWorld): Promise<void> {
    const [bookingField] = (await mergeChoices(this)).bookingFields;
    const response = await mergeDeciding(this, [
      { choice: "take_source", field: bookingField!, money: "credit" },
    ]);
    expectMerged(this, response);
  },
);

When(
  "the organiser merges them keeping the incoming bundle part",
  async function (this: TicketsWorld): Promise<void> {
    const { bookingFields } = await mergeChoices(this);
    const response = await mergeDeciding(this, [
      { choice: "take_source", field: bundleBookingField(bookingFields) },
      { choice: "keep_target", field: plainBookingField(bookingFields) },
    ]);
    expectMerged(this, response);
  },
);

Then(
  "the {word} counts one booking holding {int} place(s) and no days",
  async function (
    this: TicketsWorld,
    _listing: string,
    places: number,
  ): Promise<void> {
    expect(await keptBookingRows(this)).toEqual([
      { end_at: null, package_group_id: 0, quantity: places, start_at: null },
    ]);
  },
);

Then(
  "the booking they keep holds {int} place(s) over those {int} day(s)",
  async function (
    this: TicketsWorld,
    places: number,
    days: number,
  ): Promise<void> {
    const start = parseDateStringOrThrow(
      requiredWorldValue(this.stayStartsOn, "the stay's first day"),
      "the stay's first day",
    );
    const rows = await keptBookingRows(this);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    // The row stores the day boundaries; the story's own numbers are the days
    // themselves: a 2-day stay starting D runs D and D+1, bounded by D+2.
    expect(String(row.start_at).slice(0, 10)).toBe(start);
    expect(String(row.end_at).slice(0, 10)).toBe(addDays(start, days));
    expect(row.package_group_id).toBe(0);
    expect(row.quantity).toBe(places);
  },
);

Then(
  "the bundle part is the incoming one and the on-its-own booking is the one they opened",
  async function (this: TicketsWorld): Promise<void> {
    const rows = await keptBookingRows(this);
    const bundled = rows.filter((row) => row.package_group_id !== 0);
    const plain = rows.filter((row) => row.package_group_id === 0);
    expect(bundled).toHaveLength(1);
    expect(bundled[0]!.quantity).toBe(2);
    expect(plain).toHaveLength(1);
    expect(plain[0]!.quantity).toBe(1);
  },
);

Given(
  "a visitor booked the {word} twice, writing {string} first and {string} second",
  async function (
    this: TicketsWorld,
    listingName: string,
    first: string,
    second: string,
  ): Promise<void> {
    await visitorBooksEachListingAnswering(this, [[listingName, first]]);
    await visitorBooksEachListingAnswering(this, [[listingName, second]]);
    const sorted = (await bookingIdsOnListing(this, listingName)).toSorted(
      (a, b) => a - b,
    );
    const firstId = requiredWorldValue(sorted[0], "first booking id");
    const secondId = requiredWorldValue(sorted[1], "second booking id");
    const duplicateToken = await ticketTokenOfBooking(this, secondId);
    Object.assign(this, {
      attendeeId: firstId,
      duplicateId: secondId,
      duplicateToken,
      listingId: listingIdNamed(this, listingName),
    });
  },
);

When(
  "the organiser merges the second {word} booking into the first, keeping the {word} booking",
  async function (
    this: TicketsWorld,
    _listingName: string,
    which: string,
  ): Promise<void> {
    const { bookingFields } = await mergeChoices(this);
    const field = requiredWorldValue(bookingFields[0], "the booking choice");
    const choice = which === "incoming" ? "take_source" : "keep_target";
    expectMerged(this, await mergeDeciding(this, [{ choice, field }]));
  },
);

const checkMergedListing = async (
  world: TicketsWorld,
  listingName: string,
  kept: string,
  checkOther: (page: string, prefix: string) => void,
): Promise<void> => {
  const page = await normalisedBookingPage(world, theBooking(world));
  const prefix = `${askedQuestion(world).text} (${listingName})`;
  assertStringIncludes(page, `${prefix} ${kept}`);
  checkOther(page, prefix);
};

Then(
  "the merged {word} booking shows {string} and not {string}",
  function (
    this: TicketsWorld,
    listingName: string,
    kept: string,
    dropped: string,
  ) {
    return checkMergedListing(this, listingName, kept, (page, prefix) =>
      assert(!page.includes(`${prefix} ${dropped}`)),
    );
  },
);

Then(
  "the merged {word} booking shows {string} and keeps {string} as no longer booked",
  function (
    this: TicketsWorld,
    listingName: string,
    kept: string,
    original: string,
  ) {
    return checkMergedListing(this, listingName, kept, (page, prefix) =>
      assertStringIncludes(
        page,
        `${prefix} ${original} No longer in the order`,
      ),
    );
  },
);
