import { Then, When } from "@cucumber/cucumber";
import { assert, assertStringIncludes } from "@std/assert";
import {
  deleteHiddenAnswersFor,
  namedBookingPage,
  normalisedAttendeesList,
  setBookingPlaces,
  setListingBookingPlaces,
} from "#test/specs/support/booking-warnings.ts";
import {
  answersOnTheBookingPage,
  askedQuestion,
  ownerLastTold,
} from "#test/specs/support/buyer-questions.ts";
import { step, type TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const expectNoBookingWarnings = (page: string): void => {
  assert(!page.includes("no longer booked. Raise the quantity"));
  assert(!page.includes("needs one of its child listings booked too"));
};

const expectOnlyTicketOne = async (
  world: TicketsWorld,
  listingName: string,
  first: string,
  answersTableOnly: boolean,
): Promise<void> => {
  const page = await answersOnTheBookingPage(world, listingName);
  const scope = answersTableOnly
    ? page.slice(page.indexOf("Answers for each listing"))
    : page;
  const question = askedQuestion(world).text;
  assertStringIncludes(
    scope,
    `${question} (${listingName}, ticket 1) ${first}`,
  );
  assert(!scope.includes(`${question} (${listingName}, ticket 2)`));
};

When(
  "the organiser changes the {word} booking to {int} place(s)",
  step(setListingBookingPlaces),
);

When(
  "the organiser deletes the hidden answers on the {word} booking typing {string}",
  step(deleteHiddenAnswersFor),
);

When(
  "the organiser adds {int} place(s) on the {word} to {word}'s booking",
  step((world, places: number, listingName: string, who: string) =>
    setBookingPlaces(
      world,
      world.things.require("record", `${who} booking`),
      listingName,
      places,
    ),
  ),
);

Then(
  "the {word} booking page warns that {int} answer is for a ticket that is no longer booked",
  step(async (world, listingName: string, count: number) => {
    assertStringIncludes(
      await answersOnTheBookingPage(world, listingName),
      `${count} answer is for a ticket that is no longer booked. Raise the quantity to show them again, or delete them.`,
    );
  }),
);

Then(
  "the {word} booking page shows {string} for ticket 1 and hides ticket 2",
  step((world, listingName: string, first: string) =>
    expectOnlyTicketOne(world, listingName, first, true),
  ),
);

Then(
  "the {word} booking page shows {string} for ticket 1 and no answer for ticket 2",
  step((world, listingName: string, first: string) =>
    expectOnlyTicketOne(world, listingName, first, false),
  ),
);

Then(
  "the {word} booking page shows no warnings",
  step(async (world, listingName: string) =>
    expectNoBookingWarnings(await answersOnTheBookingPage(world, listingName)),
  ),
);

Then(
  "{word}'s booking page warns that {word} needs one of its child listings booked too",
  step(async (world, who: string, parentName: string) => {
    assertStringIncludes(
      await namedBookingPage(world, who),
      `${parentName} needs one of its child listings booked too`,
    );
  }),
);

Then(
  "{word}'s booking page shows no warnings",
  step(async (world, who: string) =>
    expectNoBookingWarnings(await namedBookingPage(world, who)),
  ),
);

for (const [phrase, expected] of [
  [
    "the organiser is told the attendee name does not match",
    "Customer name does not match.",
  ],
  [
    "the organiser is told the hidden answers were deleted",
    "Deleted the answers for items that are no longer in the order.",
  ],
] as const) {
  Then(
    phrase,
    step((world) => {
      assertStringIncludes(ownerLastTold(world), expected);
    }),
  );
}

Then(
  "the attendees list shows a warning summary naming {string}",
  step(async (world, name: string) => {
    expectIncludesAll(await normalisedAttendeesList(world), [
      "1 attendee on this page has warnings about their whole booking",
      name,
    ]);
  }),
);

Then(
  "the attendees list shows no warning summary",
  step(async (world) => {
    assert(
      !(await normalisedAttendeesList(world)).includes(
        "has warnings about their whole booking",
      ),
    );
  }),
);
