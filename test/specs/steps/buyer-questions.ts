import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import {
  answerInListDownload,
  answerOffersMoveUp,
  answersOnTheBookingPage,
  askedQuestion,
  expectTicketAnswersOnPage,
  offeredAnswersInOrder,
  organiserEditsLineAnswer,
  organiserRemovesListingOnEdit,
  ownerAddsAnswer,
  ownerAsksAnotherChoiceQuestion,
  ownerAsksChoiceQuestion,
  ownerAsksScopedQuestion,
  ownerAsksWrittenQuestion,
  ownerLastTold,
  ownerMovesAnswerUp,
  ownerTakesQuestionDown,
  questionCellsInListDownload,
  questionFieldOn,
  questionPageOffersChoices,
  visitorBooksAnswering,
  visitorBooksEachListingAnswering,
  visitorBooksTicketsAnswering,
  visitorOpensBooking,
} from "#test/specs/support/buyer-questions.ts";
import { expectDeleteMismatch } from "#test/specs/support/flash.ts";
import { step, type TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";

Given(
  "the owner asks {word} buyers {string} offering {word} or {word}",
  function (
    this: TicketsWorld,
    listingName: string,
    text: string,
    first: string,
    second: string,
  ): Promise<void> {
    return ownerAsksChoiceQuestion(this, listingName, text, [first, second]);
  },
);

Given(
  "the owner asks {word} buyers to write {string}",
  function (
    this: TicketsWorld,
    listingName: string,
    text: string,
  ): Promise<void> {
    return ownerAsksWrittenQuestion(this, text, listingName);
  },
);

Given(
  "the owner asks buyers to write {string}",
  function (this: TicketsWorld, text: string): Promise<void> {
    return ownerAsksWrittenQuestion(this, text);
  },
);

const expectBookingPageIncludes = async (
  world: TicketsWorld,
  listingName: string,
  lines: (question: string) => readonly string[],
): Promise<void> => {
  const page = await answersOnTheBookingPage(world, listingName);
  expectIncludesAll(page, [...lines(askedQuestion(world).text)]);
};

Given(
  "the owner asks Pottery and Kiln buyers to write {string} for each listing they book",
  step((world, text: string) =>
    ownerAsksScopedQuestion(world, text, "listing", ["Pottery", "Kiln"]),
  ),
);

Given(
  "the owner asks {word} buyers to write {string} for each {word} they book",
  step((world, listingName: string, text: string, scope: string) =>
    ownerAsksScopedQuestion(
      world,
      text,
      scope === "ticket" ? "quantity" : "listing",
      [listingName],
    ),
  ),
);

When(
  "a visitor books the Pottery and the Kiln together, writing {string} for the Pottery and {string} for the Kiln",
  step((world, pottery: string, kiln: string) =>
    visitorBooksEachListingAnswering(world, [
      ["Pottery", pottery],
      ["Kiln", kiln],
    ]),
  ),
);

When(
  "a visitor books 2 places on the {word}, writing {string} and {string}",
  step(visitorBooksTicketsAnswering),
);

Then(
  "the owner reads {string} for the Pottery and {string} for the Kiln on that booking",
  step((world, pottery: string, kiln: string) =>
    expectBookingPageIncludes(world, "Pottery", (q) => [
      `${q} (Pottery) ${pottery}`,
      `${q} (Kiln) ${kiln}`,
    ]),
  ),
);

Then(
  "the owner reads {string} for ticket 1 and {string} for ticket 2 on the {word} booking",
  step((world, first: string, second: string, listingName: string) =>
    expectTicketAnswersOnPage(world, listingName, [first, second]),
  ),
);

Then(
  "the list download for {word} holds {string} and {string}",
  step(async (world, listingName: string, first: string, second: string) => {
    expect(await questionCellsInListDownload(world, listingName)).toEqual([
      first,
      second,
    ]);
  }),
);

When(
  "the organiser edits the {word} answer on that booking to {string}",
  step(organiserEditsLineAnswer),
);

Then(
  "the booking page shows {string} for the {word} and notes that it was {string} at booking",
  step((world, current: string, listingName: string, original: string) =>
    expectBookingPageIncludes(world, listingName, (q) => [
      `${q} (${listingName}) ${current}`,
      `Changed. At order: "${original}".`,
    ]),
  ),
);

When(
  "the organiser removes the Kiln from that booking without confirming its answers",
  step((world) =>
    organiserRemovesListingOnEdit(world, "Pottery", "Kiln", false),
  ),
);

When(
  "the organiser removes the Kiln from that booking and confirms deleting its answers",
  step((world) =>
    organiserRemovesListingOnEdit(world, "Pottery", "Kiln", true),
  ),
);

Then(
  "the organiser is told that a removed listing still has answers",
  step((world) => {
    assertStringIncludes(
      ownerLastTold(world),
      "A listing that you removed has answers.",
    );
  }),
);

Then(
  "the booking page shows {string} for the {word} as no longer booked",
  step((world, original: string, listingName: string) =>
    expectBookingPageIncludes(world, "Pottery", (q) => [
      `${q} (${listingName}) ${original}`,
      "No longer in the order",
    ]),
  ),
);
Then(
  "a visitor booking the {word} is offered {string} with {word} and {word}",
  async function (
    this: TicketsWorld,
    listingName: string,
    text: string,
    first: string,
    second: string,
  ): Promise<void> {
    const browser = await visitorOpensBooking(this, listingName);
    assertStringIncludes(browser.pageText, text);
    questionFieldOn(this, browser);
    expectIncludesAll(browser.pageText, [first, second]);
  },
);

Then(
  "a visitor booking the {word} is not asked {string}",
  async function (
    this: TicketsWorld,
    listingName: string,
    text: string,
  ): Promise<void> {
    const browser = await visitorOpensBooking(this, listingName);
    assert(!browser.pageText.includes(text));
  },
);

When(
  "a visitor books the {word} answering {string}",
  function (
    this: TicketsWorld,
    listingName: string,
    answer: string,
  ): Promise<void> {
    return visitorBooksAnswering(this, listingName, answer);
  },
);

Then(
  "the owner reads {string} against that booking",
  async function (this: TicketsWorld, answer: string): Promise<void> {
    // The question was asked of exactly one listing in these stories, so the
    // booking it produced is on that listing's own list.
    expect(await answerInListDownload(this, "Pottery")).toBe(answer);
  },
);

Then(
  "the owner is offered no way to add answer choices",
  async function (this: TicketsWorld): Promise<void> {
    expect(await questionPageOffersChoices(this)).toBe(false);
  },
);

When(
  "the owner takes the question away, typing {string}",
  function (this: TicketsWorld, typed: string): Promise<void> {
    return ownerTakesQuestionDown(this, typed);
  },
);

Then(
  "the owner is told the question's text does not match",
  function (this: TicketsWorld): void {
    expectDeleteMismatch(this, "Question text");
    // Still there to be asked: the page the owner is on is the question's own
    // delete page, which only exists while the question does.
    assertStringIncludes(ownerLastTold(this), askedQuestion(this).text);
  },
);

Then(
  "the owner is told the question is deleted",
  function (this: TicketsWorld): void {
    assertStringIncludes(ownerLastTold(this), "Question deleted");
  },
);

Given(
  "the owner also asks {word} buyers {string} offering {word} or {word}",
  function (
    this: TicketsWorld,
    listingName: string,
    text: string,
    first: string,
    second: string,
  ): Promise<void> {
    return ownerAsksAnotherChoiceQuestion(this, listingName, text, [
      first,
      second,
    ]);
  },
);

When(
  "the owner adds {string} to {string} and moves it to the top",
  async function (
    this: TicketsWorld,
    answer: string,
    _text: string,
  ): Promise<void> {
    await ownerAddsAnswer(this, answer);
    // The answer lands last of three, so two steps take it to the top.
    for (let moved = 0; moved < 2; moved++) {
      await ownerMovesAnswerUp(this, answer);
    }
  },
);

Then(
  "a visitor booking the {word} sees {string} offering {string} in that order",
  async function (
    this: TicketsWorld,
    listingName: string,
    text: string,
    offered: string,
  ): Promise<void> {
    const expected = offered.split(", ").map((answer) => answer.trim());
    expect(await offeredAnswersInOrder(this, listingName, text)).toEqual(
      expected,
    );
  },
);

Then(
  "{string} offers no move up on the question's page",
  async function (this: TicketsWorld, answer: string): Promise<void> {
    expect(await answerOffersMoveUp(this, answer)).toBe(false);
  },
);
