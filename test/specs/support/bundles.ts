/**
 * Several things sold together as one bundle. The organiser builds and prices a
 * bundle on the group's own edit form, and a customer buys it from the bundle's
 * own page — so a form or a page that stopped working fails the story rather
 * than being reached around.
 */

import { assert, assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { getGroupPackagePrices } from "#db/groups.ts";
import { records } from "#db/record-table.ts";
import { map } from "#fp";
import { leaveEvidencePage } from "#scripts/specs/evidence/pages.ts";
import { toMinorUnits } from "#shared/currency/index.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  openAdminPage,
  openAsNewcomer,
  opensSalesPagesAt,
  type SavesNamedThingsForm,
  savesServedForm,
} from "#test/specs/support/browser.ts";
import {
  checkboxValueOffered,
  tickedCheckboxes,
} from "#test/specs/support/form-controls/reading.ts";
import {
  expectCanReallySend,
  whyValueCannotBeSent,
} from "#test/specs/support/form-controls/rules.ts";
import {
  listingIdNamed,
  listingNamed,
  rememberListing,
} from "#test/specs/support/listings.ts";
import {
  attachFileTo,
  codeOnTheLinkTheyWereGiven,
  keepsTicketFor,
} from "#test/specs/support/tickets.ts";
import {
  type ActOnOneThing,
  type AsksAboutOneThing,
  asksIfThereIs,
  type ChangeOneThing,
  type ReadAboutOneThing,
  stillThere,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { enablePublicSite } from "#test-utils/settings.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";
import type { Group, GroupListing } from "#types";

/** One thing inside a bundle, and what the bundle charges for it. */
export interface PartOfBundle {
  /** In pounds and pence, as the organiser types it. Left out keeps the
   * thing's own price. */
  bundlePrice?: number;
  name: string;
}

/** One thing before it is in a bundle, at the price it sells for by itself.
 * That price is what a blank bundle price falls back to, so a story cannot
 * leave it unsaid. */
export interface ThingForSale extends PartOfBundle {
  /** A file the organiser hands out with this part, named as the buyer sees
   * it. Left out, the part hands out nothing. */
  handsOut?: string;
  ownPrice: number;
}

/** The bundle a story is talking about. */
const bundleNamed = (world: TicketsWorld, name: string): Group =>
  world.things.require("bundle", name);

/** Put the site's public pages up and make a group, the shape every
 * bundle-building step starts from. */
export const publicSiteGroup = async (
  group: Parameters<typeof createTestGroup>[0],
): Promise<Group> => {
  await enablePublicSite();
  return createTestGroup(group);
};

/** Things that exist and belong together, before the organiser has decided
 * they are a bundle at all. */
export const thingsGroupedTogether: ChangeOneThing<ThingForSale[]> = async (
  world,
  name,
  parts,
) => {
  const group = await publicSiteGroup({ name });
  world.things.remember("bundle", name, group);
  for (const part of parts) {
    const listing = rememberListing(
      world,
      part.name,
      await createTestListing({
        groupId: group.id,
        maxAttendees: 10,
        maxQuantity: 10,
        name: part.name,
        // The site's own thank-you page: a bundle of one part otherwise falls
        // through to that part's own page and the buyer never reaches a ticket.
        thankYouUrl: "",
        unitPrice: toMinorUnits(part.ownPrice),
      }),
    );
    if (part.handsOut !== undefined) {
      await attachFileTo(listing.id, part.handsOut);
    }
  }
};

/** What the organiser fills in on the bundle's own form. Every part gets a
 * price box, so a box that disappeared would be saved as "no price" without
 * anyone noticing. */
const bundleForm = (
  world: TicketsWorld,
  parts: PartOfBundle[],
  form: HTMLFormElement,
): Record<string, string> => {
  const filledIn = Object.fromEntries(
    map((part: PartOfBundle) => {
      const box = `packagePrice${listingIdNamed(world, part.name)}`;
      return [
        box,
        part.bundlePrice === undefined ? "" : part.bundlePrice.toFixed(2),
      ] as const;
    })(parts),
  );
  expectCanReallySend(form, filledIn);
  return filledIn;
};

/** One of the organiser's own choices on the bundle form, ticked or left clear.
 * The box has to be there, be usable, and start clear: a page that came back
 * already ticked would let the story report that the organiser turned something
 * on when a real click would have turned it off. */
const choiceOnForm = (
  form: HTMLFormElement,
  field: string,
  wanted: boolean,
): string[] => {
  const value = checkboxValueOffered(form, field);
  assert(!tickedCheckboxes(form, field).includes(value));
  return wanted ? [value] : [];
};

/** The organiser unticks a box that was ticked. Unticking only means anything
 * if the page had it ticked, so a form that came back already clear fails here
 * rather than the story "changing" something that was never set. */
const boxCleared = (form: HTMLFormElement, field: string): string[] => {
  assertArrayIncludes(tickedCheckboxes(form, field), [
    checkboxValueOffered(form, field),
  ]);
  return [];
};

/** The organiser's own page for one bundle. */
type OpensBundlePage = (
  world: TicketsWorld,
  bundle: string,
) => Promise<TestBrowser>;
const bundlePage: OpensBundlePage = async (world, bundle) =>
  openAdminPage(world, `/admin/groups/${bundleNamed(world, bundle).id}/edit`);

/** The organiser fills in the bundle's own form and saves it, and is handed
 * back what the site told them — some of these saves are meant to be refused,
 * so the words matter as much as the outcome. */
const saveBundleForm: SavesNamedThingsForm<string> = async (
  world,
  name,
  fillsIn,
) => {
  const browser = await bundlePage(world, name);
  await savesServedForm(browser, fillsIn);
  return browser.pageText;
};

/** Save the bundle's own form and make sure the save really landed. A save
 * that wrote the bundle and then fell over is not an organiser building one,
 * and everything the story checks afterwards would still pass. */
const savesBundleForm = async (
  ...saving: Parameters<typeof saveBundleForm>
): Promise<void> => {
  assertStringIncludes(await saveBundleForm(...saving), GROUP_SAVED);
};

/** The organiser turns a group into a bundle, pricing each part, and says
 * whether what is inside stays private. */
export const organiserSellsAsBundle = (
  world: TicketsWorld,
  name: string,
  parts: PartOfBundle[],
  keepPartsPrivate: boolean,
): Promise<void> =>
  savesBundleForm(world, name, (page) => ({
    ...bundleForm(world, parts, page),
    hidePackageListings: choiceOnForm(page, PRIVATE_BOX, keepPartsPrivate),
    isPackage: choiceOnForm(page, BUNDLE_BOX, true),
  }));

/** What the site tells an organiser when a group's own form saves, and when a
 * group is deleted. */
export const GROUP_SAVED = "Group updated";
export const GROUP_DELETED = "Group deleted";

const BUNDLE_BOX = "isPackage";
const PRIVATE_BOX = "hidePackageListings";

/** The organiser stops selling this as a bundle, by clearing the box. Keeps
 * what they were told, because this is refused for a private bundle. */
export const organiserStopsBundling: ReadAboutOneThing = async (world, name) =>
  saveBundleForm(world, name, (page) => ({
    isPackage: boxCleared(page, BUNDLE_BOX),
  }));

/** The organiser lets people see what is inside again. */
export const organiserRevealsParts: ActOnOneThing = (world, name) =>
  savesBundleForm(world, name, (page) => ({
    hidePackageListings: boxCleared(page, PRIVATE_BOX),
  }));

/** The bundle as the site has it now, or nothing if it is gone. */
const readBundle = (world: TicketsWorld, name: string) =>
  records.groups.find(bundleNamed(world, name).id);

/** Whether the site is still selling this as one bundle. */
export const isStillABundle: AsksAboutOneThing = async (world, name) => {
  // A bundle that vanished is not the same as one that stopped being a bundle,
  // and answering "no" for both would hide a group the site destroyed.
  return stillThere(await readBundle(world, name), name).isPackage;
};

/** What the bundle charges for one part, or nothing when the organiser set no
 * price of its own for it. A part that is not in the bundle at all is a
 * different thing altogether and throws, so "no price" can never be read from a
 * part the save quietly dropped. */
export const bundleChargeForOrNull = async (
  world: TicketsWorld,
  name: string,
  part: string,
): Promise<number | null> => {
  const wanted = listingIdNamed(world, part);
  const rows = await getGroupPackagePrices(bundleNamed(world, name).id);
  const inBundle = requireValue(
    rows.find((row: GroupListing) => row.listingId === wanted),
    `The ${part} is not in the ${name} at all`,
  );
  return inBundle.packagePrice;
};

/**
 * The page a customer buys a bundle from, opened as anyone would. The slug is
 * kept on the world so an evidence capture can open the same page the story
 * read, and the page text so a story can say what it named.
 */
const openBundlePage = opensSalesPagesAt(
  (world, name) => `/ticket/${bundleNamed(world, name).slug}`,
);

export const customerOpensBundlePage: ReadAboutOneThing<TestBrowser> = async (
  world,
  name,
) => {
  const group = bundleNamed(world, name);
  const browser = await openBundlePage(world, name);
  // The box has to be there and be able to take a one, or the bundle could not
  // be chosen in a real browser however well a crafted send goes through.
  assertStringIncludes(
    browser.currentHtml,
    `name="packageQuantity${group.id}"`,
  );
  world.bundleBookingPage = browser.pageText;
  leaveEvidencePage(world, ["bundle-booking-page"], `/ticket/${group.slug}`);
  return browser;
};

/** A customer buys some of the bundle from its own page, and keeps the code
 * the site gives them under the bundle's name, so the story can read the
 * ticket they end up holding. */
type BuysBundles = (
  world: TicketsWorld,
  name: string,
  howMany: number,
) => Promise<void>;

export const customerBuysBundles: BuysBundles = async (
  world,
  name,
  howMany,
) => {
  const browser = await customerOpensBundlePage(world, name);
  // The box's name carries the group it belongs to, read off the page the
  // customer is really filling in rather than guessed from the id.
  const selected = browser.selectForm("Continue", ["email", "name"]);
  const quantityField = stillThere(
    selected.form.querySelector<HTMLSelectElement>(
      'select[name^="packageQuantity"]',
    )?.name,
    "bundle quantity box",
  );
  const filledIn = {
    email: "buyer@example.com",
    name: "Buyer",
    [quantityField]: String(howMany),
  };
  expectCanReallySend(selected.form, filledIn);
  await browser.sendSelectedForm(selected, filledIn);
  keepsTicketFor(world, [name], codeOnTheLinkTheyWereGiven(browser));
};

/** A customer buys one of the bundle — what every story but the one about
 * buying several wants. */
export const customerBuysBundle: ActOnOneThing = (world, name) =>
  customerBuysBundles(world, name, 1);

/** The organiser deletes the bundle, confirming by typing its name. Keeps what
 * they were told, because a refusal is the point of one of these rules. */
export const organiserDeletesBundle: ReadAboutOneThing = async (
  world,
  name,
) => {
  const browser = await openAdminPage(
    world,
    `/admin/groups/${bundleNamed(world, name).id}/delete`,
  );
  const values = { confirmIdentifier: name };
  const selected = browser.selectForm("Delete Group", Object.keys(values));
  expectCanReallySend(selected.form, values);
  await browser.sendSelectedForm(selected, values);
  return browser.pageText;
};

export const bundleStillExists: AsksAboutOneThing = asksIfThereIs(readBundle);

/** A customer opens one part through its own listing path. */
export const customerOpensPartPage: ReadAboutOneThing<TestBrowser> = async (
  world,
  part,
) => {
  const listing = listingNamed(world, part);
  const browser = await openAsNewcomer(`/ticket/${listing.slug}`);
  world.bundleBookingPage = browser.pageText;
  return browser;
};

/** A customer opens one of the bundle's parts on its own. Its page has to
 * answer, be that thing's page, and offer a way to book it — a row left in the
 * database that nobody can reach is not "for sale". */
export const expectPartOnSaleAlone: ActOnOneThing = async (world, part) => {
  const browser = await customerOpensPartPage(world, part);
  assertStringIncludes(browser.pageText, part);
  const box = `quantity${listingNamed(world, part).id}`;
  expect(
    whyValueCannotBeSent(browser.selectForm("Continue", [box]).form, box, "1"),
  ).toBeNull();
};
