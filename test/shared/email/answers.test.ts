/** The email answer lines: choices load from the database, free-text answers
 * arrive from the sender that holds them, and each entry sees only the
 * questions its own listing asks. */

import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { saveAttendeeAnswers } from "#db/questions/attendee-answers/save.ts";
import { questionListings } from "#db/questions/queries.ts";
import { records } from "#db/record-table.ts";
import {
  eachAnswerOnce,
  entryAnswerLines,
  entryKey,
  type FreeTextAnswers,
  type FreeTextKey,
  heldFreeTexts,
  loadOrderAnswerLines,
  orderAnswerLines,
  withoutMemberNames,
} from "#shared/email/answers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { seedListingLevelQuestion } from "#test-utils/db-helpers/question-seeds.ts";
import { makeTestEntry as makeEntry } from "#test-utils/factories.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";
import { registerStagedAnswerTests } from "./answers-staged-spec.ts";

interface SeededQuestion {
  answerId: number;
  questionId: number;
}

/** One choice question with an extra chosen option, assigned to listings. */
const seedChoiceQuestion = async (
  assignedTo: number[],
  text = "Any allergies?",
): Promise<SeededQuestion> => {
  const question = await records.questions.insert({
    displayType: "radio",
    text,
  });
  const chosen = await records.answers.insert({
    questionId: question.id,
    sortOrder: 0,
    text: "Shellfish",
  });
  await questionListings.setIds(question.id, assignedTo);
  return { answerId: chosen.id, questionId: question.id };
};

type FreeTexts = FreeTextAnswers;

describeWithEnv("order answer lines", { db: true }, () => {
  const bookedBuyer = async (listingName: string) => {
    const listing = await createTestListing({ name: listingName });
    const attendee = await createTestAttendee(
      listing.id,
      listing.slug,
      "Booked",
      "buyer@example.com",
    );
    return { attendee, listing };
  };

  /** A buyer who booked a listing and answered a choice question on it. */
  const buyerWithChosenAnswer = async (listingName: string) => {
    const { attendee, listing } = await bookedBuyer(listingName);
    const { answerId } = await seedChoiceQuestion([listing.id]);
    await saveAttendeeAnswers(new Map([[attendee.id, [answerId]]]));
    return { attendee, listing };
  };

  /** The answer lines on each of the attendee's entries, in listing order. */
  const shownLines = async (
    attendeeId: number,
    listings: readonly { id: number; name: string }[],
    freeTexts?: FreeTexts,
    packageGroupId = 0,
    parentListingId = 0,
  ) => {
    const entries = listings.map(({ id, name }) => {
      const entry = makeEntry(
        { id, name },
        {
          id: attendeeId,
          package_group_id: packageGroupId,
        },
      );
      return {
        ...entry,
        attendee: { ...entry.attendee, parent_listing_id: parentListingId },
      };
    });
    const lines = await loadOrderAnswerLines(entries, freeTexts);
    return entries.map((entry) => lines.get(entryKey(entry)));
  };

  test("shows the chosen answer of a question the listing asks", async () => {
    const { attendee, listing } = await buyerWithChosenAnswer("Fete");

    expect(await shownLines(attendee.id, [listing])).toEqual([
      [{ question: "Any allergies?", text: "Shellfish" }],
    ]);
  });

  test("keeps a question off a listing it was not assigned to", async () => {
    const { attendee, listing: asking } = await bookedBuyer("Asking");
    const other = await createTestListing({ name: "Other" });
    const { answerId } = await seedChoiceQuestion([asking.id]);
    await saveAttendeeAnswers(new Map([[attendee.id, [answerId]]]));

    expect(await shownLines(attendee.id, [other])).toEqual([[]]);
  });

  test("skips a question the attendee left unanswered", async () => {
    const { attendee, listing } = await bookedBuyer("Fete");
    await seedChoiceQuestion([listing.id]);

    expect(await shownLines(attendee.id, [listing])).toEqual([[]]);
  });

  test("places each entry's answers under its own listing", async () => {
    const { attendee, listing: first } = await bookedBuyer("One");
    const second = await createTestListing({ name: "Two" });
    const onFirst = await seedChoiceQuestion([first.id], "Diet?");
    await seedChoiceQuestion([second.id], "Shirt size?");
    await saveAttendeeAnswers(new Map([[attendee.id, [onFirst.answerId]]]));

    expect(await shownLines(attendee.id, [first, second])).toEqual([
      [{ question: "Diet?", text: "Shellfish" }],
      [],
    ]);
  });

  test("names a ticket answer in a package by its package", async () => {
    const { attendee, listing } = await bookedBuyer("Hall");
    const pack = await createTestGroup({ isPackage: true, name: "Party Pack" });
    const { question } = await seedListingLevelQuestion(
      [listing.id],
      "Pupil name",
      "quantity",
    );
    const field: FreeTextKey = `question${question.id}_line${listing.id}_0_${pack.id}_ticket0`;

    const [lines] = await shownLines(
      attendee.id,
      [listing],
      new Map([[field, "Ava"]]),
      pack.id,
    );

    expect(lines).toEqual([
      {
        concealedQuestion: "Pupil name (Party Pack, ticket 1)",
        line_scoped: true,
        question: "Pupil name (Hall in Party Pack, ticket 1)",
        text: "Ava",
      },
    ]);
  });

  test("names the dates of two answers for the same listing", async () => {
    const { attendee, listing } = await bookedBuyer("Hall");
    const { question } = await seedListingLevelQuestion([listing.id], "Note");
    const first = "2027-01-02";
    const second = "2027-01-04";
    const entries = [first, second].map((date) =>
      makeEntry(listing, { date, id: attendee.id }),
    );
    const field = (date: string): FreeTextKey =>
      `question${question.id}_line${listing.id}_0_0_ticket0_at${date}T00:00:00Z`;
    const lines = await loadOrderAnswerLines(
      entries,
      new Map([
        [field(first), "Ava"],
        [field(second), "Ben"],
      ]),
    );

    expect(entries.map((entry) => lines.get(entryKey(entry)))).toEqual([
      [
        {
          line_scoped: true,
          question: "Note (Hall, Saturday 2 January 2027)",
          text: "Ava",
        },
      ],
      [
        {
          line_scoped: true,
          question: "Note (Hall, Monday 4 January 2027)",
          text: "Ben",
        },
      ],
    ]);
  });

  test("names the package of a row that rests under a parent", async () => {
    const { attendee, listing } = await bookedBuyer("Hall");
    const pack = await createTestGroup({ isPackage: true, name: "Party Pack" });
    const { question } = await seedListingLevelQuestion(
      [listing.id],
      "Pupil name",
      "quantity",
    );
    const field: FreeTextKey = `question${question.id}_line${listing.id}_900_0_ticket0`;

    const [lines] = await shownLines(
      attendee.id,
      [listing],
      new Map([[field, "Ava"]]),
      pack.id,
      900,
    );

    expect(lines?.map(({ concealedQuestion }) => concealedQuestion)).toEqual([
      "Pupil name (Party Pack, ticket 1)",
    ]);
  });

  /** A line whose parent listing or package was deleted: the field of its
   * answer, and the words the email shows for the line. */
  const MISSING_NAMES: [
    string,
    (questionId: number, id: number) => FreeTextKey,
    string,
    number,
    number,
  ][] = [
    [
      "a deleted parent listing",
      (q, id) => `question${q}_line${id}_900_0_ticket0`,
      "Hall with #900",
      0,
      900,
    ],
    [
      "a deleted package",
      (q, id) => `question${q}_line${id}_0_901_ticket0`,
      "Hall in #901",
      901,
      0,
    ],
  ];

  for (const [name, fieldFor, words, packageId, parentId] of MISSING_NAMES) {
    test(`names a line by its number when it rests under ${name}`, async () => {
      const { attendee, listing } = await bookedBuyer("Hall");
      const { question } = await seedListingLevelQuestion(
        [listing.id],
        "Pupil name",
        "quantity",
      );
      const field = fieldFor(question.id, listing.id);
      const [lines] = await shownLines(
        attendee.id,
        [listing],
        new Map([[field, "Ava"]]),
        packageId,
        parentId,
      );

      expect(lines?.map(({ question }) => question)).toEqual([
        `Pupil name (${words}, ticket 1)`,
      ]);
    });
  }

  /** Orders that spend two reads: how many entries the order has, and the
   * free texts it holds. A free text that rests in no package reads no
   * package names. */
  const TWO_READS: [string, number, (listingId: number) => FreeTexts][] = [
    ["however many entries the order has", 2, () => new Map()],
    [
      "with free texts that rest in no package",
      1,
      (listingId) =>
        new Map<FreeTextKey, string>([
          ["12", "Coming by bus"],
          [`question13_line${listingId}_0_0_ticket0`, "Ava"],
        ]),
    ],
  ];

  for (const [name, entryCount, freeTexts] of TWO_READS) {
    test(`spends fixed database reads ${name}`, async () => {
      const { attendee, listing } = await buyerWithChosenAnswer("Fete");
      const entry = makeEntry({ id: listing.id }, { id: attendee.id });

      const calls = await countDatabaseCalls(2, () =>
        loadOrderAnswerLines(
          Array.from({ length: entryCount }, () => entry),
          freeTexts(listing.id),
        ),
      );

      expect(calls).toBe(2);
    });
  }
});

registerStagedAnswerTests({
  eachAnswerOnce,
  entryKey,
  heldFreeTexts,
  orderAnswerLines,
  withoutMemberNames,
});

describe("entryAnswerLines", () => {
  const entry = makeEntry({ id: 3 }, { id: 9 });
  const line = { question: "Diet?", text: "Vegan" };

  test("reads one entry's lines", () => {
    expect(
      entryAnswerLines(new Map([[entryKey(entry), [line]]]))(entry),
    ).toEqual([line]);
  });

  test("throws for a booking row the loader never filled", () => {
    expect(() => entryAnswerLines(new Map())(entry)).toThrow(
      `Missing map key ${entryKey(entry)}`,
    );
  });
});

describe("eachAnswerOnce", () => {
  test("keeps the first of two equal lines and every different one", () => {
    const vegan = { question: "Diet?", text: "Vegan" };
    expect(
      eachAnswerOnce([
        vegan,
        { question: "Diet?", text: "None" },
        { ...vegan },
        { question: "Diet? Vegan", text: "" },
      ]),
    ).toEqual([
      vegan,
      { question: "Diet?", text: "None" },
      { question: "Diet? Vegan", text: "" },
    ]);
  });
});
