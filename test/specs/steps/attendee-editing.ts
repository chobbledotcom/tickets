import { expect } from "@std/expect";
import { t } from "#i18n";
import { adminBrowser, scenarioBrowser } from "#test/specs/support/browser.ts";
import {
  addAttendee,
  createListing,
  fieldValueOnPage,
  gotoListing,
  lineIndexOnPage,
  linePlacesOnPage,
  openAttendeeEditor,
} from "#test/specs/support/e2e-actions.ts";
import { expectInlineError } from "#test/specs/support/flash.ts";
import {
  listingIdNamed,
  rememberListing,
  rememberListingById,
} from "#test/specs/support/listings.ts";
import {
  requiredWorldValue,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

const ART_CLASS = "Art Class";
const MORNING = "Morning Workshop";
const EVENING = "Evening Seminar";

/** The new details an organiser types in, and the booking that must survive. */
interface Rename {
  address: string;
  email: string;
  newName: string;
  oldName: string;
  phone: string;
  places: string;
  special_instructions: string;
}

const ALICE: Rename = {
  address: "42 Oak Street",
  email: "alice.johnson@example.com",
  newName: "Alice Johnson",
  oldName: "Alice Smith",
  phone: "+449876543210",
  places: "2",
  special_instructions: "Needs wheelchair access",
};

const BOB: Rename = {
  address: "7 Pine Avenue",
  email: "robert@example.com",
  newName: "Robert Jones",
  oldName: "Bob Jones",
  phone: "+441111222333",
  places: "1",
  special_instructions: "Vegetarian meals",
};

/** Add the person to a fresh Art Class through the quick-add form. */
const addToArtClass = async (
  world: TicketsWorld,
  person: Rename,
): Promise<TestBrowser> => {
  const browser = await adminBrowser(world);
  const id = await createListing(browser, { name: ART_CLASS });
  await rememberListingById(world, ART_CLASS, Number(id));
  await addAttendee(browser, {
    name: person.oldName,
    quantity: person.places,
  });
  expect(browser.containsText(`Added ${person.oldName}`)).toBe(true);
  return browser;
};

/** Type the new name and contact details into the real attendee editor. */
const saveNewDetails = async (
  world: TicketsWorld,
  person: Rename,
): Promise<TestBrowser> => {
  const browser = await adminBrowser(world);
  await openAttendeeEditor(browser);
  await browser.submitForm(
    {
      address: person.address,
      email: person.email,
      name: person.newName,
      phone: person.phone,
      specialInstructions: person.special_instructions,
    },
    "Save Customer",
  );
  expect(browser.containsText(`Updated ${person.newName}`)).toBe(true);
  return browser;
};

/** Every detail is checked in the box it belongs to, so two values landing in
 * each other's field fails. The old name survives only in the activity log, so
 * the name is read from its box too rather than from anywhere on the page. */
const expectSavedDetails = (world: TicketsWorld, person: Rename): void => {
  const browser = scenarioBrowser(world);
  expect(fieldValueOnPage(browser, "name")).toBe(person.newName);
  expect(fieldValueOnPage(browser, "address")).toBe(person.address);
  expect(fieldValueOnPage(browser, "email")).toBe(person.email);
  expect(fieldValueOnPage(browser, "phone")).toBe(person.phone);
  expect(fieldValueOnPage(browser, "specialInstructions")).toBe(
    person.special_instructions,
  );
};

/** The booking kept its places, and the check-in is exactly as it was. */
const expectKeptBooking = (
  world: TicketsWorld,
  person: Rename,
  checkedIn: boolean,
): void => {
  const browser = scenarioBrowser(world);
  expect(linePlacesOnPage(browser, listingIdNamed(world, ART_CLASS))).toBe(
    person.places,
  );
  expect(browser.currentHtml.includes("Checked in")).toBe(checkedIn);
};

/** Save one listing's places for the attendee whose editor is open. The editor
 * names its fields by line position, so the line is read from the page first. */
const savePlaces = async (
  browser: TestBrowser,
  name: string,
  listingId: number,
  places: string,
): Promise<void> => {
  await browser.submitForm(
    { name, [`qty${lineIndexOnPage(browser, listingId)}`]: places },
    "Save Customer",
  );
  expect(browser.containsText(`Updated ${name}`)).toBe(true);
};

Given(
  "Alice Smith is checked in for Art Class with two places",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await addToArtClass(this, ALICE);
    // Two places: the roster's Check in opens the count page. Its select
    // starts on the whole party, so one submit admits both places.
    await browser.clickLink("Check in");
    await browser.submitForm({}, "Check in");
    expect(browser.containsText(`Checked ${ALICE.oldName} in`)).toBe(true);
  },
);

Given(
  "Bob Jones has one Art Class place and is not checked in",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await addToArtClass(this, BOB);
    expect(browser.containsText("Check out")).toBe(false);
  },
);

Given(
  "the organiser saves two places in one tab but leaves the name blank in the other",
  async function (this: TicketsWorld): Promise<void> {
    const browser = scenarioBrowser(this);
    await openAttendeeEditor(browser);
    const first = browser.selectForm("Save Customer");
    const listing = listingIdNamed(this, ART_CLASS);
    const field = `qty${lineIndexOnPage(browser, listing)}`;
    await browser.visit(browser.currentUrl);
    const second = browser.selectForm("Save Customer");
    await browser.sendSelectedForm(first, { [field]: "2" });
    expect(linePlacesOnPage(browser, listing)).toBe("2");
    await browser.sendSelectedForm(second, { name: "   " });
    expectInlineError(browser, t("error.name_required"));
    expect(linePlacesOnPage(browser, listing)).toBe("1");
  },
);

When(
  "the organiser corrects the name to Robert Jones on the form with the error",
  async function (this: TicketsWorld): Promise<void> {
    const browser = scenarioBrowser(this);
    await browser.submitForm({ name: BOB.newName }, "Save Customer");
    expect(browser.containsText(`Updated ${BOB.newName}`)).toBe(true);
  },
);

Then(
  "Robert Jones has two Art Class places",
  function (this: TicketsWorld): void {
    const browser = scenarioBrowser(this);
    expect(fieldValueOnPage(browser, "name")).toBe(BOB.newName);
    expect(linePlacesOnPage(browser, listingIdNamed(this, ART_CLASS))).toBe(
      "2",
    );
  },
);

When(
  "the organiser renames her to Alice Johnson and saves new contact details",
  async function (this: TicketsWorld): Promise<void> {
    await saveNewDetails(this, ALICE);
  },
);

When(
  "the organiser renames him to Robert Jones and saves new contact details",
  async function (this: TicketsWorld): Promise<void> {
    await saveNewDetails(this, BOB);
  },
);

Then(
  "Alice Johnson's record shows her new contact details",
  function (this: TicketsWorld): void {
    expectSavedDetails(this, ALICE);
  },
);

Then(
  "Robert Jones's record shows his new contact details",
  function (this: TicketsWorld): void {
    expectSavedDetails(this, BOB);
  },
);

Then(
  "Alice Johnson still has two Art Class places and is still checked in",
  function (this: TicketsWorld): void {
    expectKeptBooking(this, ALICE, true);
  },
);

Then(
  "Robert Jones still has one Art Class place and is not checked in",
  function (this: TicketsWorld): void {
    expectKeptBooking(this, BOB, false);
  },
);

Then(
  "the Art Class attendee list does not show Alice Smith",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await adminBrowser(this);
    await gotoListing(browser, ART_CLASS);
    expect(browser.containsText(ALICE.newName)).toBe(true);
    expect(browser.containsText(ALICE.oldName)).toBe(false);
  },
);

Given(
  "Alice Smith and Bob Jones each have a Morning Workshop place",
  async function (this: TicketsWorld): Promise<void> {
    for (const name of [MORNING, EVENING]) {
      const listing = await createTestListing({
        maxAttendees: 50,
        maxQuantity: 5,
        name,
      });
      rememberListing(this, name, listing);
    }
    this.attendeeIds = [];
    for (const person of [ALICE, BOB]) {
      const { attendee } = await createTestAttendeeDirect(
        listingIdNamed(this, MORNING),
        person.oldName,
        person.email,
      );
      this.attendeeIds.push(attendee.id);
    }
  },
);

When(
  "the organiser moves both of them to Evening Seminar",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await adminBrowser(this);
    const ids = requiredWorldValue(this.attendeeIds, "attendee ids");
    const morning = listingIdNamed(this, MORNING);
    const evening = listingIdNamed(this, EVENING);
    for (const [index, attendeeId] of ids.entries()) {
      const name = [ALICE, BOB][index]!.oldName;
      // Give the new listing a place, then take the old listing's place away.
      await browser.visit(`/admin/attendees/${attendeeId}/edit`);
      expect(browser.containsText(MORNING)).toBe(true);
      expect(browser.containsText(EVENING)).toBe(true);
      await savePlaces(browser, name, evening, "1");
      await savePlaces(browser, name, morning, "0");
    }
  },
);

Then(
  "each of them has one Evening Seminar place and none on Morning Workshop",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await adminBrowser(this);
    const ids = requiredWorldValue(this.attendeeIds, "attendee ids");
    for (const attendeeId of ids) {
      await browser.visit(`/admin/attendees/${attendeeId}/edit`);
      expect(linePlacesOnPage(browser, listingIdNamed(this, EVENING))).toBe(
        "1",
      );
      expect(linePlacesOnPage(browser, listingIdNamed(this, MORNING))).toBe(
        "0",
      );
    }
  },
);

Then(
  "Morning Workshop has no attendees",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await adminBrowser(this);
    await gotoListing(browser, MORNING);
    expect(browser.containsText(ALICE.oldName)).toBe(false);
    expect(browser.containsText(BOB.oldName)).toBe(false);
  },
);

Then(
  "Evening Seminar shows Alice Smith and Bob Jones",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await adminBrowser(this);
    await gotoListing(browser, EVENING);
    expect(browser.containsText(ALICE.oldName)).toBe(true);
    expect(browser.containsText(BOB.oldName)).toBe(true);
  },
);
