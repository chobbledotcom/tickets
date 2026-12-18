/**
 * The record and the person's page, where a note's picture shows, and what
 * the organiser is told when the site refuses to keep the note.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { regionShowsPicture } from "#test/specs/support/attendee-images.ts";
import {
  browserSeenBy,
  CUSTOMER,
  rememberBrowser,
  scenarioBrowser,
} from "#test/specs/support/browser.ts";
import {
  noteTooLongMessage,
  recordKeptAbout,
  recordNoteWithPicture,
  saveRecordWithOverLongNote,
} from "#test/specs/support/record-note-images.ts";
import {
  requiredWorldValue,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";

/** The region a rendered note shows in, on the record page and the person's
 * page alike. */
const RENDERED_NOTE = "div.contact-notes";

Given(
  "the site has a note about {word} with a picture called {string} in it",
  // The step books the person through the ticket form and seeds the note
  // directly, so it needs headroom over the five-second default.
  { timeout: 15_000 },
  async function (
    this: TicketsWorld,
    who: string,
    name: string,
  ): Promise<void> {
    await recordNoteWithPicture(this, who, name);
  },
);

When(
  "the organiser saves {word}'s record with a note past the length limit",
  async function (this: TicketsWorld, who: string): Promise<void> {
    rememberBrowser(
      this,
      CUSTOMER,
      await saveRecordWithOverLongNote(this, who),
    );
  },
);

Then(
  "the record's note shows the {string} picture",
  function (this: TicketsWorld, _name: string): void {
    // The record page also carries the raw note in its editor box, so the
    // rendered note region is the only place this assertion can look.
    regionShowsPicture(
      browserSeenBy(this, CUSTOMER).currentHtml,
      RENDERED_NOTE,
      this,
    );
  },
);

Then(
  "the stats \\/ notes panel shows the {string} picture",
  function (this: TicketsWorld, _name: string): void {
    regionShowsPicture(scenarioBrowser(this).currentHtml, RENDERED_NOTE, this);
  },
);

Then(
  "the returned note shows the {string} picture",
  function (this: TicketsWorld, _name: string): void {
    regionShowsPicture(
      browserSeenBy(this, CUSTOMER).currentHtml,
      RENDERED_NOTE,
      this,
    );
  },
);

Then(
  "the organiser is told the note is too long",
  function (this: TicketsWorld): void {
    const browser = browserSeenBy(this, CUSTOMER);
    expect(browser.answered).toBe(200);
    expect(browser.redirectedTo).toBe("");
    assert(!browser.currentHtml.includes('class="entity-tabs"'));
    assertStringIncludes(browser.pageText, noteTooLongMessage());
  },
);

Then(
  "the note kept about {word} still holds what was typed before",
  async function (this: TicketsWorld, who: string): Promise<void> {
    const typedBefore = requiredWorldValue(
      this.noteImage,
      "the picture a story named",
    ).noteText;
    const record = await recordKeptAbout(who);
    expect(record.adminNotes).toBe(typedBefore);
    expect(record.publicBookingCount).toBe(0);
  },
);
