/**
 * The record the site keeps about one person, and the organiser's page for
 * putting it right. A contact is found by a one-way code made from their email,
 * so the real address is never stored — every helper here starts from the email
 * the story names and lets the site work that code out.
 */

import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { base64ToBase64Url } from "#crypto/utils.ts";
import {
  type ContactRecord,
  getContactRecord,
  hashEmail,
  saveContactRecord,
} from "#db/contact-preferences.ts";
import { mapNotNullish } from "#fp";
import { leaveEvidencePage } from "#scripts/specs/evidence/pages.ts";
import { openAdminPage } from "#test/specs/support/browser.ts";
import { whyValueCannotBeSent } from "#test/specs/support/form-controls/rules.ts";
import type {
  ReadAboutOneThing,
  TicketsWorld,
} from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { controlsIn } from "#test-utils/test-browser/forms.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

/** What the organiser types into the record's form. A box left out here keeps
 * whatever the page already had in it, the way it would for a person who edits
 * one field and presses save. */
interface RecordEdit {
  bookedByHand?: string;
  bookedThroughTheSite?: string;
  messages?: string;
  note?: string;
  sentMessages?: string;
  visits?: string;
}

/** Where one person's record lives, under the one-way code made from their
 *  email rather than the address itself. */
/** The plain counts a stored contact record carries, whatever else it holds. */
interface StoredCounts {
  bookedByHand: number;
  bookedThroughTheSite: number;
  visits: number;
}

const recordPath = (code: string): string => `/admin/history/${code}`;

/** Everything the site has stored about them right now. */
export const recordFor = async (email: string): Promise<ContactRecord> =>
  getContactRecord(await hashEmail(email), await getTestPrivateKey());

/** Someone the site has already seen, with a history behind them. */
export const contactWithHistory = async (
  email: string,
  history: StoredCounts & {
    lastContacted: string;
    messages: number;
    note: string;
  },
): Promise<void> => {
  await saveContactRecord(await hashEmail(email), {
    adminBookingCount: history.bookedByHand,
    adminNotes: history.note,
    contactCount: history.messages,
    lastContact: history.lastContacted,
    lastSubject: "Hello",
    publicBookingCount: history.bookedThroughTheSite,
    sentCount: 0,
    visits: history.visits,
  });
};

/** The organiser opens someone's record. The address it lives at is kept on
 *  the world because it is made from a one-way code, not from the email, so an
 *  evidence capture has no path it could write by hand. */
export const openRecord: ReadAboutOneThing<TestBrowser> = async (
  world,
  email,
) => {
  const code = base64ToBase64Url(await hashEmail(email));
  leaveEvidencePage(
    world,
    ["contact-record", "record-put-right"],
    recordPath(code),
  );
  const browser = await openAdminPage(world, recordPath(code));
  expect(browser.answered).toBe(200);
  expectIncludesAll(browser.currentHtml, ["Contact record", code]);
  assert(!browser.currentHtml.includes('class="entity-tabs"'));
  return browser;
};

/** The boxes on the page, by the words this file uses for them. */
const BOXES = {
  bookedByHand: "adminBookingCount",
  bookedThroughTheSite: "publicBookingCount",
  messages: "messages",
  note: "adminNotes",
  sentMessages: "sentMessages",
  visits: "visits",
} as const;

/** The organiser fills the record's own form in and saves it. Every box has to
 * be on the page — including the ones this edit does not touch, because those
 * are carried forward from what the page showed, so a box that quietly vanished
 * would be saved as nothing without anyone noticing. What the organiser types
 * must also be something the box itself would accept, so a story can never send
 * what a real form would block. */
export const saveRecord = async (
  world: TicketsWorld,
  email: string,
  edit: RecordEdit,
): Promise<TestBrowser> => {
  const browser = await openRecord(world, email);
  const selected = browser.selectForm("Save record", Object.values(BOXES));
  const names = controlsIn(selected.form).map((control) =>
    control.getAttribute("name"),
  );
  expect(names).toEqual(expect.arrayContaining(Object.values(BOXES)));
  const values = Object.fromEntries(
    mapNotNullish(([word, box]: [string, string]) => {
      const typed = edit[word as keyof RecordEdit];
      if (typed === undefined) return;
      expect(whyValueCannotBeSent(selected.form, box, typed)).toBeNull();
      return [box, typed] as const;
    })(Object.entries(BOXES)),
  );
  await browser.sendSelectedForm(selected, values);
  return browser;
};

/** What one of the record's boxes is filled in with when the page is opened. */
export const boxShows = (
  browser: TestBrowser,
  word: keyof typeof BOXES,
  value: string,
): void => {
  expect(browser.currentHtml).toMatch(
    new RegExp(`name="${BOXES[word]}"[^>]*value="${value}"`),
  );
};
