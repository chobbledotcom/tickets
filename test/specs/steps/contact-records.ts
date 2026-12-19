import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import {
  browserSeenBy,
  CUSTOMER,
  rememberBrowser,
} from "#test/specs/support/browser.ts";
import {
  boxShows,
  contactWithHistory,
  openRecord,
  recordFor,
  saveRecord,
} from "#test/specs/support/contact-records.ts";
import { emailFor } from "#test/specs/support/emails.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

/** The record page the organiser is looking at. */
const recordPage = (world: TicketsWorld): TestBrowser =>
  browserSeenBy(world, CUSTOMER);

Given(
  "the site has seen {word} book {int} times and get in touch {int} times",
  function (
    this: TicketsWorld,
    who: string,
    booked: number,
    messages: number,
  ): Promise<void> {
    return contactWithHistory(emailFor(who), {
      bookedByHand: 2,
      bookedThroughTheSite: booked,
      lastContacted: "2026-06-01T10:00:00.000Z",
      messages,
      note: `**VIP** ${who}`,
      visits: 9,
    });
  },
);

Given(
  "the site has a note about {word} saying {string}",
  function (this: TicketsWorld, who: string, note: string): Promise<void> {
    return contactWithHistory(emailFor(who), {
      bookedByHand: 0,
      bookedThroughTheSite: 0,
      lastContacted: "",
      messages: 0,
      note,
      visits: 0,
    });
  },
);

When(
  "the organiser opens {word}'s record",
  async function (this: TicketsWorld, who: string): Promise<void> {
    rememberBrowser(this, CUSTOMER, await openRecord(this, emailFor(who)));
  },
);

When(
  "the organiser sets {word}'s messages to {int}",
  async function (
    this: TicketsWorld,
    who: string,
    messages: number,
  ): Promise<void> {
    rememberBrowser(
      this,
      CUSTOMER,
      await saveRecord(this, emailFor(who), {
        messages: String(messages),
      }),
    );
  },
);

When(
  "the organiser sets {word}'s bookings to {int} and note to {string}",
  async function (
    this: TicketsWorld,
    who: string,
    booked: number,
    note: string,
  ): Promise<void> {
    rememberBrowser(
      this,
      CUSTOMER,
      await saveRecord(this, emailFor(who), {
        bookedThroughTheSite: String(booked),
        note,
      }),
    );
  },
);

When(
  "the organiser leaves {word}'s site bookings blank",
  async function (this: TicketsWorld, who: string): Promise<void> {
    rememberBrowser(
      this,
      CUSTOMER,
      await saveRecord(this, emailFor(who), {
        bookedThroughTheSite: "",
      }),
    );
  },
);

Then(
  "the record shows {word} booked {int} times through the site",
  function (this: TicketsWorld, _who: string, booked: number): void {
    boxShows(recordPage(this), "bookedThroughTheSite", String(booked));
  },
);

Then(
  "the record shows {int} bookings the organiser added for {word}",
  function (this: TicketsWorld, added: number, _who: string): void {
    boxShows(recordPage(this), "bookedByHand", String(added));
  },
);

Then(
  "the record shows {word} has visited {int} times",
  function (this: TicketsWorld, _who: string, visits: number): void {
    boxShows(recordPage(this), "visits", String(visits));
  },
);

Then(
  "the record shows the note about {word} written out",
  function (this: TicketsWorld, who: string): void {
    const html = recordPage(this).currentHtml;
    // The note is kept as the organiser typed it and shown made-up, so bold
    // stays bold rather than arriving as raw markup; the seeded timestamp
    // formats cleanly rather than falling back to "Never".
    assertStringIncludes(html, `<strong>VIP</strong> ${who}`);
    assertStringIncludes(html, "1 Jun 26, 10:00");
    assert(!html.includes("Never"));
  },
);

Then(
  "the record shows nothing was ever counted",
  function (this: TicketsWorld): void {
    // Every count, not just the two the page happens to show first.
    boxShows(recordPage(this), "visits", "0");
    boxShows(recordPage(this), "bookedThroughTheSite", "0");
    boxShows(recordPage(this), "bookedByHand", "0");
    boxShows(recordPage(this), "messages", "0");
  },
);

Then(
  "the record says they have never been in touch",
  function (this: TicketsWorld): void {
    const browser = recordPage(this);
    // Case-sensitive label-anchored check: the page's description always
    // contains lowercase "never", so a case-insensitive substring check would
    // pass even if the Last contacted placeholder were removed.
    assertStringIncludes(browser.pageText, "Last contacted: Never");
    assert(!browser.currentHtml.includes("Note preview"));
  },
);

/** The note the site has kept about them, however the story words the check. */
const expectNoteKept = async function (
  this: TicketsWorld,
  who: string,
  note: string,
): Promise<void> {
  expect((await recordFor(emailFor(who))).adminNotes).toBe(note);
};

Then("the note kept about {word} is {string}", expectNoteKept);
Then("the note kept about {word} is still {string}", expectNoteKept);

Then(
  "the record shows {word} has been in touch {int} times",
  function (this: TicketsWorld, _who: string, messages: number): void {
    boxShows(recordPage(this), "messages", String(messages));
  },
);

Then(
  "{word} is counted as having been in touch {int} times",
  async function (
    this: TicketsWorld,
    who: string,
    messages: number,
  ): Promise<void> {
    expect((await recordFor(emailFor(who))).contactCount).toBe(messages);
  },
);

Then(
  "{word} is counted as having booked no times at all",
  async function (this: TicketsWorld, who: string): Promise<void> {
    const record = await recordFor(emailFor(who));
    expect(record.publicBookingCount).toBe(0);
    expect(record.adminBookingCount).toBe(0);
  },
);
