/** The group's own page changing its members: one checkbox list where the
 * group's listings start checked, and one save that sets the group to the
 * checked listings. */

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
import { tickedCheckboxes } from "#test/specs/support/form-controls/reading.ts";
import { fillSelectedAndSend } from "#test/specs/support/form-controls.ts";
import { findOrCreateGroup, groupNamed } from "#test/specs/support/groups.ts";
import { listingNamed } from "#test/specs/support/listings.ts";
import {
  type TicketsWorld,
  whatTheyWereTold,
} from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { usableInputsOfKind } from "#test-utils/test-browser/forms.ts";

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

/** Find the listing by the label on its own usable checkbox. */
const boxOn = (
  form: HTMLFormElement,
  listingName: string,
): HTMLInputElement => {
  const box = usableInputsOfKind(form, "checkbox").find(
    (input) =>
      input.name === "listingIds" &&
      input.closest("label")?.textContent.trim() === listingName,
  );
  if (!box) throw new Error(`No ${listingName} box in the membership form`);
  if (!box.getAttribute("value")) {
    throw new Error(`The ${listingName} box has no value`);
  }
  return box;
};

/** The group page, ready for a form send, with the window kept for the
 * story's later checks. */
const openMembershipForm = async (world: TicketsWorld, groupName: string) => {
  const path = await groupPagePath(groupName);
  const browser = await visiting(await adminBrowser(world), path);
  rememberBrowser(world, ORGANISER, browser);
  const selected = browser.selectForm(t("common.save"), ["listingIds"]);
  expect(selected.action).toBe(`${path}/set-listings`);
  expect(selected.method).toBe("post");
  return { browser, selected };
};

/** Clear or tick one listing's box and save the whole membership. */
const saveBox = async (
  world: TicketsWorld,
  groupName: string,
  listingName: string,
  ticked: boolean,
): Promise<void> => {
  const { browser, selected } = await openMembershipForm(world, groupName);
  const box = boxOn(selected.form, listingName);
  expect(box.hasAttribute("checked")).toBe(!ticked);
  const otherValues = tickedCheckboxes(selected.form, "listingIds").filter(
    (value) => value !== box.value,
  );
  await fillSelectedAndSend(
    browser,
    selected,
    {},
    {
      listingIds: ticked ? [...otherValues, box.value] : otherValues,
    },
  );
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
  const { selected } = await openMembershipForm(world, groupName);
  return boxOn(selected.form, listingName).hasAttribute("checked");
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
