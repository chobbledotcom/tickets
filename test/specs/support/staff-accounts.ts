/**
 * Invited staff setting up their own account through the same pages they use
 * outside a story. The owner creates the invite from Users; the invited person
 * follows that link, chooses a password, then proves it by logging in from a
 * separate browser of their own.
 */

import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { getAllUsers } from "#db/users.ts";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import {
  browserSeenBy,
  newcomerSends,
  type OpensOneFixedPage,
  ORGANISER,
  openAdminPage,
  opensAdminPageAt,
  rememberBrowser,
} from "#test/specs/support/browser.ts";
import {
  expectInlineError,
  expectPostRedirect,
} from "#test/specs/support/flash.ts";
import {
  type RowOnList,
  rowsOnList,
} from "#test/specs/support/form-controls/reading.ts";
import { fillInAndSend } from "#test/specs/support/form-controls.ts";
import type {
  ActOnOnePerson,
  ActOnTheStory,
  TicketsWorld,
} from "#test/specs/support/world.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

/** Staff roles whose account journeys are shared by the acceptance stories. */
export type InvitedStaffRole = "editor" | "manager" | "scanner";

/** The password an invited staff member chooses for themselves. */
const STAFF_PASSWORD = "a-good-long-password";

/** The name under which a manager's separate browser is kept. */
const managerBrowserName = (who: string): string => `manager ${who}`;

/** The name under which the owner's one-time link is kept until it is used. */
const managerInviteName = (who: string): string =>
  `the manager invite for ${who}`;

/** Something the owner does about one person in one role, answering with
 * words: what the site said, or the link it gave them. */
type InvitesSomebody = (
  world: TicketsWorld,
  who: string,
  role: InvitedStaffRole,
) => Promise<string>;

/** The owner fills in the rendered invite form and is handed back whatever the
 * site said. Some invites are meant to be refused, so the words matter as much
 * as the outcome. The role must be one the form itself offers. */
export const ownerSendsInviteForm: InvitesSomebody = async (
  world,
  who,
  role,
) => {
  const browser = await openAdminPage(world, "/admin/users/new");
  await fillInAndSend(
    browser,
    { adminLevel: role, username: who },
    t("users.invite.submit"),
  );
  return browser.pageText;
};

/** The one-time link on a page the owner was shown, or nothing when the site
 * gave them none. */
export const inviteLinkIn = (said: string): string | undefined =>
  Array.from(said.matchAll(/\/join\/[A-Za-z0-9_-]+/g), ([link]) => link)[0];

/** The owner fills in the rendered invite form and reads back the link the
 * site gives them, for every story that needs a working invite rather than a
 * refused one. */
export const createStaffInvite: InvitesSomebody = async (world, who, role) =>
  requireValue(
    inviteLinkIn(await ownerSendsInviteForm(world, who, role)),
    `The owner was given no link to send ${who}`,
  );

/** One person's row on the list of everybody who may sign in, found by the
 * username that links into their own page. The site files usernames in lower
 * case, so the row is found the way the site keeps it rather than the way the
 * story spells it. */
export const rowForPersonOnList = (
  world: TicketsWorld,
  who: string,
): RowOnList => {
  const html = browserSeenBy(world, ORGANISER).currentHtml;
  return requireValue(
    rowsOnList(html, /\/admin\/users\/(\d+)$/).find(
      (row) => row.name.toLowerCase() === who.toLowerCase(),
    ),
    `The list holds nobody called "${who}"`,
  );
};

/** The owner opens the list of everybody who may sign in. */
export const ownerOpensWhoMaySignIn: OpensOneFixedPage =
  opensAdminPageAt("/admin/users");

/** How many people may sign in at all — an invite waiting to be used counts,
 * because that person already has a username reserved on the site. */
export const howManyMaySignIn = async (): Promise<number> =>
  (await getAllUsers()).length;

/** The invited person follows the real link and chooses their password in the
 * form it serves. This browser holds only the single-use invitation visit. */
export const acceptStaffInvite = (invite: string): Promise<TestBrowser> =>
  newcomerSends(
    invite,
    { password: STAFF_PASSWORD, passwordConfirm: STAFF_PASSWORD },
    t("join.set_password.submit"),
  );

/** Follow an invite and keep the resulting browser under one story name. */
export const rememberAcceptedStaffInvite = async (
  world: TicketsWorld,
  browserName: string,
  invite: string,
): Promise<TestBrowser> =>
  rememberBrowser(world, browserName, await acceptStaffInvite(invite));

/** Sign in through the ordinary login form from a fresh browser, and hand
 * back the browser they are now looking at. */
const signsInOnAFreshPage = async (
  who: string,
  password: string,
): Promise<TestBrowser> => {
  const browser = await newcomerSends(
    "/admin/",
    { password, username: who },
    t("login.submit"),
  );
  if (browser.answered === 422) {
    expectInlineError(browser, t("error.login_failed"));
  } else {
    expectPostRedirect(browser, "/admin");
  }
  return browser;
};

/** Sign in with these credentials and keep the window under one story name,
 * for whoever needs a signed-in window of their own — a staff member's, or
 * the owner's second one. Curried on the credentials, so each caller names
 * whose they are. */
export const signInAndRemember =
  (credentials: { password: string; username: string }) =>
  async (world: TicketsWorld, browserName: string): Promise<TestBrowser> =>
    rememberBrowser(
      world,
      browserName,
      await signsInOnAFreshPage(credentials.username, credentials.password),
    );

/** The activated staff member signs in, then keeps that signed-in browser
 * for their later actions. */
export const logStaffIn = async (
  world: TicketsWorld,
  who: string,
  browserName: string,
): Promise<TestBrowser> =>
  signInAndRemember({ password: STAFF_PASSWORD, username: who })(
    world,
    browserName,
  );

/** The account journey every invited role shares: the owner invites them, the
 * invited person follows their link and chooses a password, they sign in, and
 * the story keeps their signed-in window under one browser name. Each role
 * names the role its invite form offers, the browser its pages run in, and
 * the name its one-time link is kept under — one pending invite per role. */
export const invitedRoleJourney = (named: {
  browserName: string;
  inviteName: string;
  role: InvitedStaffRole;
}) => {
  const invites: ActOnOnePerson = async (world, who) => {
    const invite = await createStaffInvite(world, who, named.role);
    world.things.remember("told", named.inviteName, invite);
  };

  const followsInvite: ActOnTheStory = async (world) => {
    await rememberAcceptedStaffInvite(
      world,
      named.browserName,
      world.things.require("told", named.inviteName),
    );
  };

  const logsIn: ActOnOnePerson = async (world, who) => {
    await logStaffIn(world, who, named.browserName);
  };

  /** Somebody invited, activated and signed in. Signing in a second person
   * after a first is a story bug: every later step would quietly be taken by
   * the first one. */
  const signedIn: ActOnOnePerson = async (world, who) => {
    assert(
      !world.things.recall("browser", named.browserName),
      `Someone is already the signed-in ${named.role}, so ${who} cannot be as well`,
    );
    await invites(world, who);
    await followsInvite(world);
    await logsIn(world, who);
  };

  const browser = (world: TicketsWorld): TestBrowser =>
    browserSeenBy(world, named.browserName);

  return { browser, followsInvite, invites, logsIn, signedIn };
};

/** The owner invites a manager through the rendered Users form. */
export const ownerInvitesManager: ActOnOnePerson = async (world, who) => {
  world.things.remember(
    "told",
    managerInviteName(who),
    await createStaffInvite(world, who, "manager"),
  );
};

/** The manager follows the owner's link, chooses a password, and then really
 * signs in from their own new browser. */
export const managerAcceptsInviteAndLogsIn: ActOnOnePerson = async (
  world,
  who,
) => {
  await acceptStaffInvite(world.things.require("told", managerInviteName(who)));
  await logStaffIn(world, who, managerBrowserName(who));
};

/** One named manager's signed-in browser. */
export const managerBrowser = (world: TicketsWorld, who: string): TestBrowser =>
  browserSeenBy(world, managerBrowserName(who));

/** Whether somebody can sign in with this password, proved by opening a page
 * only the signed-in staff may see. Merely being refused once proves
 * nothing: the sign-in page shows everybody the same form, so the page they
 * land on afterwards is the answer. */
export const signsInAndCanOpen = async (
  who: string,
  password: string,
  maySeeWhenSignedIn: string,
): Promise<boolean> => {
  const browser = await signsInOnAFreshPage(who, password);
  const loggedIn = browser.answered === 200;
  const answered = await browser.visit(maySeeWhenSignedIn);
  expect(answered).toBe(200);
  const opened = browser.currentUrl.replace(/\/$/, "") === maySeeWhenSignedIn;
  expect(opened).toBe(loggedIn);
  return opened;
};

/** Whether an invited staff member can still sign in with the password they
 * chose. The site files usernames in lower case, so the username is typed
 * the way the site keeps it. */
export const staffMemberCanSignIn = (who: string): Promise<boolean> =>
  signsInAndCanOpen(who.toLowerCase(), STAFF_PASSWORD, "/admin/attendees");
