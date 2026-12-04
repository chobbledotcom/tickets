/**
 * The public list of everything the site sells, as somebody who has never been
 * here before reads it.
 *
 * A way in is read off the list's own links, never built from a slug: a thing
 * whose link the list stopped showing is a thing no visitor can reach, however
 * happily its page still answers when asked for directly.
 */

import { expect } from "@std/expect";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  browserSeenBy,
  CUSTOMER,
  openAsNewcomer,
  rememberBrowser,
} from "#test/specs/support/browser.ts";
import { groupNamed } from "#test/specs/support/groups.ts";
import { whatTheCustomerSees } from "#test/specs/support/list-narrowing.ts";
import { putsPlainThingOnSale } from "#test/specs/support/listings.ts";
import type {
  ActOnOneThing,
  AsksAboutOneThing,
  ReadAboutOneThing,
  TicketsWorld,
} from "#test/specs/support/world.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import type { TestListingOverrides } from "#test-utils/factories.ts";

/** The address the site sells one named thing from, whether that name belongs
 * to a single thing or to a group of them. */
export const wayIntoNamed: ReadAboutOneThing = async (world, name) => {
  const listing = world.things.recall("listing", name);
  return `/ticket/${listing ? listing.slug : (await groupNamed(name)).slug}`;
};

/** Whether the list in front of the customer offers a way into one named
 * thing. */
const listOffersWayInto: AsksAboutOneThing = async (world, name) => {
  const wayIn = await wayIntoNamed(world, name);
  return browserSeenBy(world, CUSTOMER).links.some(
    ({ href }) => href === wayIn,
  );
};

/** What the list says about one thing: whether it names it, and whether it
 * leads there. Curried on the answer wanted, because the two rules are the
 * same reading with both answers turned around — and a name with no link is
 * as broken as a link the visitor was never told about. */
const expectListedOrNot =
  (offered: boolean): ActOnOneThing =>
  async (world, name) => {
    expect(whatTheCustomerSees(world).includes(name)).toBe(offered);
    expect(await listOffersWayInto(world, name)).toBe(offered);
  };

export const expectOffered = expectListedOrNot(true);
export const expectNoWayInto = expectListedOrNot(false);

/** Somebody who was handed a link opens it themselves. Whatever the list shows,
 * the page behind the link is the organiser's promise to the people they gave
 * it to. */
export const openedFromALinkTheyWereGiven: ReadAboutOneThing = async (
  world,
  name,
) => (await openAsNewcomer(await wayIntoNamed(world, name))).pageText;

/** Every word in this order, and none of them missing. Reading the page once
 * and comparing where each lands is what proves an order rather than mere
 * presence. */
const expectInThisOrder = (page: string, words: string[]): void => {
  const found = words.map((word) => {
    const at = page.indexOf(word);
    if (at < 0) throw new Error(`The list never says "${word}"`);
    return at;
  });
  expect(found).toEqual([...found].toSorted((a, b) => a - b));
};

/** Checks the customer's page for one set of words, in the order given. */
type ExpectsWordsInOrder = (world: TicketsWorld, words: string[]) => void;

/** What the customer is looking at, read once, and checked for these words in
 * this order. Every ordering rule on the public list is this. */
const expectCustomerSeesInOrder: ExpectsWordsInOrder = (world, words) => {
  expectInThisOrder(whatTheCustomerSees(world), words);
};

/** Two things read back in the order the site lists them. */
type ExpectsTwoInOrder = (
  world: TicketsWorld,
  first: string,
  second: string,
) => void;

/** The bundles come first, under their own heading and in the order named,
 * and everything else on sale begins below them. */
export const expectBundlesGatheredFirst: ExpectsTwoInOrder = (
  world,
  first,
  second,
) =>
  expectCustomerSeesInOrder(world, [
    t("public.packages"),
    first,
    second,
    t("public.all_bookable_listings"),
  ]);

/** This thing sits below the bundles, among everything else on sale. */
export const expectBelowTheBundles = (
  world: TicketsWorld,
  name: string,
): void =>
  expectCustomerSeesInOrder(world, [t("public.all_bookable_listings"), name]);

/** Something on sale, set up the way one story needs it. Curried on that
 * difference, so each way of selling a thing is one line rather than another
 * fixture of its own. */
const sellsSomethingThatIs =
  (alsoSet: TestListingOverrides): ActOnOneThing =>
  async (world, name) => {
    await putsPlainThingOnSale(world, name, alsoSet);
  };

/** Something people buy without ever turning up to be let in — a raffle
 * ticket, a donation. */
export const sellsSomethingNobodyAttends = sellsSomethingThatIs({
  purchaseOnly: true,
});

/** Something on sale that the organiser keeps off the public list. */
export const sellsSomethingQuietly = sellsSomethingThatIs({ hidden: true });

/** How a group holds one of its things: on sale as normal, off sale, or full
 * with no room left. */
export type PartState = "full" | "off sale" | "on sale";

/** A group of things, sold as a bundle or not, kept off the list or not, each
 * part in whatever state the story wants it. */
export const groupHolding = async (
  world: TicketsWorld,
  name: string,
  parts: { name: string; state: PartState }[],
  options: {
    asBundle?: boolean;
    describedAs?: string;
    keptOffTheList?: boolean;
  } = {},
): Promise<void> => {
  const group = await createTestGroup({
    description: options.describedAs ?? "",
    hidden: options.keptOffTheList ?? false,
    isPackage: options.asBundle ?? false,
    name,
  });
  for (const part of parts) {
    const listing = await createTestListing({
      groupId: group.id,
      // A part with no room left is full from the moment it is made, which is
      // the state a sold-out bundle part is really in.
      maxAttendees: part.state === "full" ? 0 : 50,
      name: part.name,
    });
    world.things.remember("listing", part.name, listing);
    if (part.state === "off sale") await deactivateTestListing(listing.id);
  }
};

/** The customer opens one group's items from the site menu. The link is
 *  followed, never built, so a menu that stopped offering it fails here. */
export const customerOpensGroupFromMenu: ActOnOneThing = async (
  world,
  name,
) => {
  const browser = await openAsNewcomer("/listings");
  await browser.clickLink(name);
  rememberBrowser(world, CUSTOMER, browser);
};

/** The owner gives the site its name, which heads every public page. */
export const siteIsCalled = (title: string): Promise<void> =>
  settings.update.websiteTitle(title);
