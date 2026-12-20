import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { getListingsByGroupId, groups } from "#db/groups.ts";
import { t } from "#i18n";
import {
  keepsWhatTheOrganiserSaw,
  ORGANISER,
  openAdminPage,
} from "#test/specs/support/browser.ts";
import { expectInlineError } from "#test/specs/support/flash.ts";
import { fillInAndSend } from "#test/specs/support/form-controls.ts";
import {
  findOrCreateGroup,
  groupActionPath,
  groupNamed,
} from "#test/specs/support/groups.ts";
import { rememberListing } from "#test/specs/support/listings.ts";
import {
  type TicketsWorld,
  whatWasKeptFor,
} from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import {
  createTestListing,
  storedListingNames,
} from "#test-utils/db-helpers/listings.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

const countKept = whatWasKeptFor("record");

/** The duplicate form's URL, built from the group's id. The form's fields are
 * read off the served page in `fillInAndSend`, so a form that stopped rendering
 * any field fails there instead of the send going through. */
const DUPLICATE_PATH = groupActionPath("duplicate");

/** The submit button the duplicate form carries — the production i18n key, not
 * a copied wording, so a rename in the catalog reaches the story too. Looked up
 * at call time, because the catalog is not loaded at module-import time. */
const duplicateButton = (): string => t("group_actions.submit_duplicate");

/** Set up a group with one member, both remembered by the names the story uses.
 * The member's date is what the form will shift; storing the listing under its
 * name lets the story read it back through that name after the copy. */
Given(
  "the site has a group called {string} with {string} starting on {string}",
  async function (
    this: TicketsWorld,
    groupName: string,
    memberName: string,
    date: string,
  ): Promise<void> {
    const group = await findOrCreateGroup(groupName);
    rememberListing(
      this,
      memberName,
      await createTestListing({
        date: `${date}T09:00`,
        groupId: group.id,
        name: memberName,
      }),
    );
  },
);

/** The site already has a group with one member; their exact stored date is the
 * story's own concern rather than something the form drives. */
Given(
  "the site has a group called {string} with {string} in it",
  async function (
    this: TicketsWorld,
    groupName: string,
    memberName: string,
  ): Promise<void> {
    const group = await findOrCreateGroup(groupName);
    rememberListing(
      this,
      memberName,
      await createTestListing({
        date: "2026-06-01T09:00",
        groupId: group.id,
        name: memberName,
      }),
    );
  },
);

/** The path the organiser's own list of groups is on. */
const GROUPS_LIST_PATH = "/admin/groups";

/** The organiser opens the duplicate form for one group, fills it in from what
 * the page offers, and sends it. What the site told them afterwards is kept
 * under the organiser's name — the same place every "the organiser is told …"
 * step reads from — because a refused copy lands back on the form with words on
 * it, and a successful one lands on the new group's page. */
const organiserDuplicatesGroup = async (
  world: TicketsWorld,
  sourceName: string,
  fillsIn: Record<string, string>,
): Promise<TestBrowser> => {
  const source = await groupNamed(sourceName);
  world.things.remember("record", "duplicate source id", source.id);
  world.things.remember(
    "record",
    "groups before copy",
    (await groups.getAll()).length,
  );
  world.things.remember(
    "record",
    "listings before copy",
    (await storedListingNames()).length,
  );
  const browser = await openAdminPage(world, DUPLICATE_PATH(source.id));
  expect(browser.answered).toBe(200);
  await fillInAndSend(browser, fillsIn, duplicateButton());
  keepsWhatTheOrganiserSaw(world, browser);
  return browser;
};

/** A copy that shifts the name and the date. The form gives every field, so the
 * story sends them all — leaving any out is its own step, not a default this one
 * fills in. */
When(
  "the organiser copies the {string} group as {string}, renaming {string} to {string} and shifting the date from {string} to {string}",
  async function (
    this: TicketsWorld,
    source: string,
    newName: string,
    find: string,
    replace: string,
    dateFind: string,
    dateReplace: string,
  ): Promise<void> {
    await organiserDuplicatesGroup(this, source, {
      dateFind: dateFind,
      dateReplace: dateReplace,
      nameFind: find,
      nameReplace: replace,
      newName: newName,
    });
  },
);

/** A copy that renames the members but does not shift their dates. The date
 * fields are sent empty, which the form treats as "leave each date as it was". */
When(
  "the organiser copies the {string} group as {string}, renaming {string} to {string}",
  async function (
    this: TicketsWorld,
    source: string,
    newName: string,
    find: string,
    replace: string,
  ): Promise<void> {
    await organiserDuplicatesGroup(this, source, {
      dateFind: "",
      dateReplace: "",
      nameFind: find,
      nameReplace: replace,
      newName: newName,
    });
  },
);

/** A copy with no name replacement at all — the form's find/replace fields stay
 * blank, so each member keeps its name. Names are unique across the site, which
 * is what this scenario is about to find out. */
When(
  "the organiser copies the {string} group as {string} with no name replacement",
  async function (
    this: TicketsWorld,
    source: string,
    newName: string,
  ): Promise<void> {
    await organiserDuplicatesGroup(this, source, {
      dateFind: "",
      dateReplace: "",
      nameFind: "",
      nameReplace: "",
      newName: newName,
    });
  },
);

Then(
  "the organiser is told a member would keep a name already taken",
  function (this: TicketsWorld): void {
    const sourceId = countKept(this, "duplicate source id");
    const [memberName] = this.things.names("listing");
    const browser = this.things.require("browser", ORGANISER);
    expectInlineError(
      browser,
      t("fields.validation.clone_name_taken", { name: memberName }),
      409,
    );
    expect(browser.offersAWayToPost(DUPLICATE_PATH(sourceId))).toBe(true);
  },
);

/** A group is offered on the organiser's list when its name is the link text of
 * a row — asserting a followable link, not just visible text, so a regression
 * that rendered the name as plain text would fail here. */
Then(
  "the organiser's list offers the {string} group",
  async function (this: TicketsWorld, name: string): Promise<void> {
    const browser = await openAdminPage(this, GROUPS_LIST_PATH);
    assertArrayIncludes(
      browser.links.map(({ text }) => text),
      [name],
    );
  },
);

Then(
  "the organiser's list does not offer the {string} group",
  async function (this: TicketsWorld, name: string): Promise<void> {
    const browser = await openAdminPage(this, GROUPS_LIST_PATH);
    assert(!browser.pageText.includes(name));
  },
);

/** One group's members, kept in the store, read back by the story's name for
 * the group. Used for the count and the per-member reads, because there is no
 * user-facing form action the "one member called X" assertion could drive. */
const membersOf = async (groupName: string) => {
  const group = await groupNamed(groupName);
  return getListingsByGroupId(group.id);
};

/** The group has exactly one member, it is the named one, and it falls on the
 * given day at the exact stored 09:00 UTC timestamp. Both the new copy and the
 * original are checked the same way: a copy that landed a second member, whose
 * member was renamed, or whose date/time shifted wrongly fails here. */
const assertOneMemberOn = async (
  groupName: string,
  memberName: string,
  day: string,
): Promise<void> => {
  const members = await membersOf(groupName);
  expect(members).toHaveLength(1);
  const member = members[0]!;
  expect(member.name).toBe(memberName);
  expect(member.date).toBe(`${day}T09:00:00.000Z`);
};

Then(
  "the {string} group has one member called {string}, starting on {string}",
  async function (
    this: TicketsWorld,
    groupName: string,
    memberName: string,
    day: string,
  ): Promise<void> {
    await assertOneMemberOn(groupName, memberName, day);
  },
);

/** The original group is asserted with the same check as the copy: it kept its
 * one member, named and dated as the story left it. Sharing the helper keeps the
 * two `Then`s from drifting on what "still has" actually proves. */
Then(
  "the original {string} group still has {string} starting on {string}",
  async function (
    this: TicketsWorld,
    groupName: string,
    memberName: string,
    day: string,
  ): Promise<void> {
    await assertOneMemberOn(groupName, memberName, day);
  },
);

Then(
  "the {string} group still has exactly one member",
  async function (this: TicketsWorld, groupName: string): Promise<void> {
    expect((await membersOf(groupName)).length).toBe(1);
    expect((await groups.getAll()).length).toBe(
      countKept(this, "groups before copy"),
    );
    expect((await storedListingNames()).length).toBe(
      countKept(this, "listings before copy"),
    );
  },
);
