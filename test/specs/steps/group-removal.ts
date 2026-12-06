/** The group's own page changing its members: one checkbox list where the
 * group's listings start checked, and one save that sets the group to the
 * checked listings. */

import { Given, Then, When } from "@cucumber/cucumber";
import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { assignListingsToGroup } from "#db/groups/membership/package-writes.ts";
import { t } from "#i18n";
import {
  adminBrowser,
  adminPageHtmlAt,
  keepsWhatTheOrganiserSaw,
  ORGANISER,
  rememberBrowser,
  visiting,
} from "#test/specs/support/browser.ts";
import { hasFlag } from "#test/specs/support/form-controls/reading.ts";
import { fillInAndSend } from "#test/specs/support/form-controls.ts";
import { findOrCreateGroup, groupNamed } from "#test/specs/support/groups.ts";
import { listingNamed } from "#test/specs/support/listings.ts";
import {
  type TicketsWorld,
  whatTheyWereTold,
} from "#test/specs/support/world.ts";
import { attrValue } from "#test-utils/test-browser/forms.ts";
import { regexCollect } from "#test-utils/test-browser/parsing.ts";
import { findForms } from "#test-utils/test-browser/pressing.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

Given(
  "the site also has {string} in the {string} group",
  async function (
    this: TicketsWorld,
    listingName: string,
    groupName: string,
  ): Promise<void> {
    const group = await findOrCreateGroup(groupName);
    await assignListingsToGroup([listingNamed(this, listingName).id], group.id);
  },
);

/** The group's own record page, found by the name the story calls it. */
const groupPagePath = async (groupName: string): Promise<string> =>
  `/admin/groups/${(await groupNamed(groupName)).id}`;

/** The one form that sets the group's members. */
const membershipFormOn = (html: string, path: string): string => {
  const form = findForms(html).find(
    (entry) => entry.action === `${path}/set-listings`,
  );
  if (!form) throw new Error(`No membership form on ${path}`);
  return form.body;
};

const boxesOn = (form: string): string[] =>
  regexCollect(
    /<input\b[^>]*name="listingIds"[^>]*>/gi,
    form,
    (match) => match[0],
  );

/** One listing's checkbox on the served form: its value and whether it starts
 * checked. */
const boxOn = (
  form: string,
  listingName: string,
): { checked: boolean; value: string } => {
  for (const tag of boxesOn(form)) {
    const at = form.indexOf(tag);
    const label = form.slice(at + tag.length, form.indexOf("</label>", at));
    if (!label.includes(listingName)) continue;
    const value = attrValue(tag, "value");
    if (!value) throw new Error(`The ${listingName} box has no value`);
    return { checked: hasFlag(tag, "checked"), value };
  }
  throw new Error(`No ${listingName} box in the membership form`);
};

const checkedValuesOf = (form: string): string[] =>
  boxesOn(form)
    .filter((tag) => hasFlag(tag, "checked"))
    .map((tag) => attrValue(tag, "value"))
    .filter((value): value is string => value !== null);

/** The group page, ready for a form send, with the window kept for the
 * story's later checks. */
const openGroupPage = async (
  world: TicketsWorld,
  groupName: string,
): Promise<TestBrowser> => {
  const path = await groupPagePath(groupName);
  const browser = await visiting(await adminBrowser(world), path);
  return rememberBrowser(world, ORGANISER, browser);
};

/** Clear or tick one listing's box and save the whole membership. */
const saveBox = async (
  world: TicketsWorld,
  groupName: string,
  listingName: string,
  ticked: boolean,
): Promise<void> => {
  const path = await groupPagePath(groupName);
  const browser = await openGroupPage(world, groupName);
  const form = membershipFormOn(browser.currentHtml, path);
  const box = boxOn(form, listingName);
  expect(box.checked).toBe(!ticked);
  const otherValues = checkedValuesOf(form).filter(
    (value) => value !== box.value,
  );
  await fillInAndSend(browser, {}, t("common.save"), {
    listingIds: ticked ? [...otherValues, box.value] : otherValues,
  });
  keepsWhatTheOrganiserSaw(world, browser);
};

When(
  "the organiser unchecks {string} on the {string} group's page and saves",
  async function (
    this: TicketsWorld,
    listingName: string,
    groupName: string,
  ): Promise<void> {
    await saveBox(this, groupName, listingName, false);
  },
);

When(
  "the organiser checks {string} on the {string} group's page and saves",
  async function (
    this: TicketsWorld,
    listingName: string,
    groupName: string,
  ): Promise<void> {
    await saveBox(this, groupName, listingName, true);
  },
);

Then(
  "the organiser is told the listings were saved to the group",
  function (this: TicketsWorld): void {
    assertStringIncludes(
      whatTheyWereTold(this, ORGANISER),
      t("success.listings_saved_to_group"),
    );
  },
);

/** Whether the group page now checks one listing's box. */
const savedChecked = async (
  world: TicketsWorld,
  groupName: string,
  listingName: string,
): Promise<boolean> => {
  const path = await groupPagePath(groupName);
  return boxOn(
    membershipFormOn(await adminPageHtmlAt(world, path), path),
    listingName,
  ).checked;
};

Then(
  "the {string} group's page shows {string} {word}",
  async function (
    this: TicketsWorld,
    groupName: string,
    listingName: string,
    state: string,
  ): Promise<void> {
    expect(await savedChecked(this, groupName, listingName)).toBe(
      state === "checked",
    );
  },
);

Then(
  "the {string} group's page says unchecked listings leave the group",
  async function (this: TicketsWorld, groupName: string): Promise<void> {
    const path = await groupPagePath(groupName);
    assertStringIncludes(
      await adminPageHtmlAt(this, path),
      t("groups.detail.listings_save_note"),
    );
  },
);
