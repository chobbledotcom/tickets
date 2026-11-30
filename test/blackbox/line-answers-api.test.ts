/** The admin API writes one answer for each booking line, and the question
 * bookings endpoint reads each answer with its line. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import type { Api } from "#test/blackbox/api.ts";
import {
  addGlowPack,
  addQuestion,
  attendeeIds,
  type Discos,
  openDiscos,
  textOf,
} from "#test/blackbox/discos.ts";
import { addListing, type SeededListing } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const CREATE = "/api/admin/attendees";

const CREATED = v.object({ attendee: v.object({ id: v.number() }) });

const LINE = v.strictObject({
  listing_id: v.number(),
  package_group_id: v.number(),
  parent_listing_id: v.number(),
  start_at: v.nullable(v.string()),
});

const BOOKINGS = v.object({
  bookings: v.array(
    v.object({
      free_text: v.nullable(v.string()),
      line: v.nullable(LINE),
    }),
  ),
});

/** The answers that a question holds, as its bookings endpoint gives them. */
const storedAnswers = async (api: Api, question: number) =>
  v.parse(
    BOOKINGS,
    (await api.get(`/api/admin/questions/${question}/bookings`)).body,
  ).bookings;

/** The line of a listing that is booked on its own, with no date. */
const ownLine = (listing: SeededListing, parent = 0) => ({
  listing_id: listing.id,
  package_group_id: 0,
  parent_listing_id: parent,
  start_at: null,
});

const lineAnswer = (
  questionId: number,
  listing: SeededListing,
  freeText: string,
) => ({ freeText, line: { listing_id: listing.id }, questionId });

const oneEach = (...listings: SeededListing[]) =>
  listings.map(({ id }) => ({ listingId: id, quantity: 1 }));

/** Create a booking through the API, which must accept it. */
const created = async (api: Api, body: Record<string, unknown>) => {
  const answer = await api.post(CREATE, { name: "Line Buyer", ...body });
  expect(answer.status).toBe(201);
  return v.parse(CREATED, answer.body).attendee.id;
};

/** The pupil names now on the booking, and its booking note. */
const expectAnswers = async (
  api: Api,
  { note, pupil }: { note: number; pupil: number },
  pupils: { free_text: string; line: ReturnType<typeof ownLine> }[],
) => {
  expect(await storedAnswers(api, pupil)).toEqual(pupils);
  expect(await storedAnswers(api, note)).toEqual([
    { free_text: "Call first", line: null },
  ]);
};

/** A booking of both discos with a pupil name for each, and a booking note. */
const bookedBoth = async () => {
  const shop = await openDiscos();
  const { api, discoA, discoB, owner } = shop;
  const pupil = await addQuestion(owner, "Pupil name", "listing");
  const note = await addQuestion(owner, "Booking note", "booking");
  const id = await created(api, {
    answers: [
      { freeText: "Call first", questionId: note },
      lineAnswer(pupil, discoA, "Ava"),
      lineAnswer(pupil, discoB, "Ben"),
    ],
    lines: oneEach(discoA, discoB),
  });
  return { id, note, pupil, shop };
};

/** A body that the create refuses, and the reason it gives. */
type Refusal = [
  name: string,
  body: (shop: Discos, pupil: number, note: number) => Record<string, unknown>,
  error: string,
];

const REFUSALS: Refusal[] = [
  [
    "a booking answer to a question that asks once for each listing",
    ({ discoA }, pupil) => ({
      answers: [{ freeText: "Ava", questionId: pupil }],
      lines: oneEach(discoA),
    }),
    "answers[0] names a question this booking does not ask",
  ],
  [
    "a line on a question that asks once for the booking",
    ({ discoA }, _pupil, note) => ({
      answers: [lineAnswer(note, discoA, "Call first")],
      lines: oneEach(discoA),
    }),
    "answers[0] names a booking question, which does not take booking row fields",
  ],
  [
    "a line that the booking does not book",
    ({ discoA, discoB }, pupil) => ({
      answers: [lineAnswer(pupil, discoB, "Ben")],
      lines: oneEach(discoA),
    }),
    "answers[0].line does not name a booked row",
  ],
  [
    "a line that is not an object",
    ({ discoA }, pupil) => ({
      answers: [{ freeText: "Ava", line: "Disco A", questionId: pupil }],
      lines: oneEach(discoA),
    }),
    "answers[0].line needs a listing_id and valid booking row fields",
  ],
  [
    "a line answer that is not text",
    ({ discoA }, pupil) => ({
      answers: [
        { freeText: 5, line: { listing_id: discoA.id }, questionId: pupil },
      ],
      lines: oneEach(discoA),
    }),
    "answers[0].freeText must be text",
  ],
  [
    "two answers for the same line",
    ({ discoA }, pupil) => ({
      answers: [
        lineAnswer(pupil, discoA, "Ava"),
        lineAnswer(pupil, discoA, "Amy"),
      ],
      lines: oneEach(discoA),
    }),
    "answers[1] answers question PUPIL twice for the same booking row",
  ],
];

describeWithEnv(
  "answers for each line through the admin API",
  { db: true },
  () => {
    test("creates an answer for each line, and the bookings endpoint names each line", async () => {
      const booked = await bookedBoth();
      const { api, discoA, discoB } = booked.shop;

      await expectAnswers(api, booked, [
        { free_text: "Ava", line: ownLine(discoA) },
        { free_text: "Ben", line: ownLine(discoB) },
      ]);
    });

    test("an update changes one line, clears one with blank text, and keeps the booking answer", async () => {
      const booked = await bookedBoth();
      const { id, pupil, shop } = booked;
      const { api, discoA, discoB } = shop;

      const patched = await api.put(`${CREATE}/${id}`, {
        answers: [
          lineAnswer(pupil, discoA, "Ava Lee"),
          lineAnswer(pupil, discoB, "  "),
        ],
      });

      expect(patched.status).toBe(200);
      await expectAnswers(api, booked, [
        { free_text: "Ava Lee", line: ownLine(discoA) },
      ]);
    });

    test("an empty answers list clears the booking answer and keeps the line answers", async () => {
      const { id, note, pupil, shop } = await bookedBoth();

      const cleared = await shop.api.put(`${CREATE}/${id}`, { answers: [] });

      expect(cleared.status).toBe(200);
      expect(await storedAnswers(shop.api, note)).toEqual([]);
      expect(await storedAnswers(shop.api, pupil)).toHaveLength(2);
    });

    test("the attendee table marks a booking whose line answer changed", async () => {
      const { id, pupil, shop } = await bookedBoth();
      const { api, discoA, owner } = shop;
      const table = async () =>
        textOf((await owner.get(`/admin/listing/${discoA.id}/attendees`)).html);
      expect(await table()).not.toContain("(changed)");

      await api.put(`${CREATE}/${id}`, {
        answers: [lineAnswer(pupil, discoA, "Ava Lee")],
      });

      expect(await table()).toContain("(changed)");
    });

    for (const [name, body, error] of REFUSALS) {
      test(`refuses ${name} and books nothing`, async () => {
        const shop = await openDiscos();
        const pupil = await addQuestion(shop.owner, "Pupil name", "listing");
        const note = await addQuestion(shop.owner, "Booking note", "booking");

        const refused = await shop.api.post(CREATE, {
          name: "Line Buyer",
          ...body(shop, pupil, note),
        });

        expect([refused.status, refused.body]).toEqual([
          400,
          { error: error.replace("PUPIL", String(pupil)) },
        ]);
        expect(await attendeeIds(shop.api, shop.discoA)).toEqual([]);
      });
    }

    test("refuses a line on a listing that the question does not ask", async () => {
      const shop = await openDiscos();
      const { api, discoA, discoB, owner } = shop;
      const pupil = await addQuestion(owner, "Pupil name", "listing", discoA);
      await addQuestion(owner, "Kit size", "listing", discoB);

      const refused = await api.post(CREATE, {
        answers: [lineAnswer(pupil, discoB, "Ben")],
        lines: oneEach(discoA, discoB),
        name: "Line Buyer",
      });

      expect([refused.status, refused.body]).toEqual([
        400,
        { error: "answers[0] names a question this listing does not ask" },
      ]);
    });

    test("finds a child's line by its parent, named or not", async () => {
      const shop = await openDiscos();
      const { api, discoA, discoB, owner } = shop;
      const child = await addGlowPack(shop, [discoA]);
      const note = await addQuestion(owner, "Child note", "listing", child);
      const withParent = (parent: number, packageGroup?: number) => ({
        answers: [
          {
            ...lineAnswer(note, child, "Glow"),
            line: {
              listing_id: child.id,
              package_group_id: packageGroup,
              parent_listing_id: parent,
            },
          },
        ],
        lines: oneEach(discoA, discoB, child),
        name: "Child Buyer",
      });

      expect((await api.post(CREATE, withParent(discoB.id))).status).toBe(400);
      expect((await api.post(CREATE, withParent(discoA.id, 9))).status).toBe(
        400,
      );
      await created(api, withParent(discoA.id, 0));
      await created(api, {
        answers: [lineAnswer(note, child, "Glow")],
        lines: oneEach(discoA, discoB, child),
      });

      expect(await storedAnswers(api, note)).toEqual([
        { free_text: "Glow", line: ownLine(child, discoA.id) },
        { free_text: "Glow", line: ownLine(child, discoA.id) },
      ]);
    });

    test("needs the date of a line when one listing is booked on two dates", async () => {
      const { api, owner } = await openDiscos();
      const fair = await addListing(api, {
        listing_type: "daily",
        max_attendees: 10,
        name: "Daily Fair",
      });
      const note = await addQuestion(owner, "Day note", "listing", fair);
      const dates = ["2027-01-02", "2027-01-04"];
      const onDay = (date: string, freeText: string) => ({
        freeText,
        line: { listing_id: fair.id, start_at: `${date}T00:00:00Z` },
        questionId: note,
      });
      const id = await created(api, {
        answers: dates.map((date, day) => onDay(date, `Day ${day + 1}`)),
        lines: dates.map((date) => ({ date, listingId: fair.id, quantity: 1 })),
      });

      const ambiguous = await api.put(`${CREATE}/${id}`, {
        answers: [lineAnswer(note, fair, "Either day")],
      });
      const dated = await api.put(`${CREATE}/${id}`, {
        answers: [onDay("2027-01-04", "Second day")],
      });

      expect([ambiguous.status, ambiguous.body]).toEqual([
        400,
        { error: "answers[0].line must identify one booked row" },
      ]);
      expect(dated.status).toBe(200);
      expect(
        (await storedAnswers(api, note)).map(({ free_text }) => free_text),
      ).toEqual(["Day 1", "Second day"]);
    });
  },
);
