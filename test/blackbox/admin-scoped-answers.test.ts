import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import { addQuestion, fieldFor, openDiscos } from "#test/blackbox/discos.ts";
import type { App } from "#test/blackbox/driver.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const CREATE = "/api/admin/attendees";

const CREATED_ATTENDEE = v.object({
  attendee: v.object({ id: v.number() }),
});

const QUESTION_BOOKINGS = v.object({
  bookings: v.array(
    v.object({
      free_text: v.string(),
      line: v.object({
        listing_id: v.number(),
        package_group_id: v.number(),
        parent_listing_id: v.number(),
        start_at: v.nullable(v.string()),
        ticket: v.number(),
      }),
    }),
  ),
});

const createdId = (answer: { body: unknown; status: number }): number => {
  expect(answer.status).toBe(201);
  return v.parse(CREATED_ATTENDEE, answer.body).attendee.id;
};

const edit = (id: number) => `/admin/attendees/${id}/edit`;

const textareaValue = async (owner: App, id: number, field: string) => {
  const { html } = await owner.get(edit(id));
  const pattern = new RegExp(
    `<textarea[^>]* name="${field}"[^>]*>\\n?([\\s\\S]*?)</textarea>`,
  );
  return html.match(pattern)?.[1];
};

const bookingInputValue = async (owner: App, id: number, question: number) => {
  const { html } = await owner.get(edit(id));
  return html.match(
    new RegExp(`<input[^>]* name="question${question}"[^>]* value="([^"]*)"`),
  )?.[1];
};

const freeTextAnswer = (
  questionId: number,
  listingId: number,
  freeText: string,
  unit = 0,
) => ({ freeText, line: { listing_id: listingId, ticket: unit }, questionId });

describeWithEnv(
  "admin writes of scoped free text",
  { db: true, triggers: true },
  () => {
    test("creates and patches a listing answer without deleting other answers", async () => {
      const { api, discoA, discoB, owner } = await openDiscos();
      const line = await addQuestion(owner, "Listing note", "listing");
      const booking = await addQuestion(owner, "Booking note", "booking");
      const id = createdId(
        await api.post(CREATE, {
          answers: [
            { freeText: "Booking text", questionId: booking },
            freeTextAnswer(line, discoA.id, "Disco A text"),
            freeTextAnswer(line, discoB.id, "Disco B text"),
          ],
          lines: [discoA, discoB].map(({ id: listingId }) => ({
            listingId,
            quantity: 1,
          })),
          name: "Line Buyer",
        }),
      );
      const aField = `${fieldFor(line, discoA)}_at`;
      const bField = `${fieldFor(line, discoB)}_at`;
      expect(await textareaValue(owner, id, aField)).toBe("Disco A text");
      const patched = await api.put(`${CREATE}/${id}`, {
        answers: [freeTextAnswer(line, discoA.id, "Updated A text")],
      });
      expect(patched.status).toBe(200);
      expect(await textareaValue(owner, id, aField)).toBe("Updated A text");
      expect(await textareaValue(owner, id, bField)).toBe("Disco B text");
      expect(await bookingInputValue(owner, id, booking)).toBe("Booking text");

      const cleared = await api.put(`${CREATE}/${id}`, { answers: [] });
      expect(cleared.status).toBe(200);
      expect(await bookingInputValue(owner, id, booking)).toBe("");
      expect(await textareaValue(owner, id, aField)).toBe("Updated A text");
    });

    test("uses each dated row's own field and requires a date for an ambiguous slot", async () => {
      const { api, owner } = await openDiscos();
      const listing = await addListing(api, {
        listing_type: "daily",
        max_attendees: 10,
        name: "Daily Fair",
      });
      const line = await addQuestion(owner, "Listing note", "listing", listing);
      const dates = ["2027-01-02", "2027-01-04"] as const;
      const lines = dates.map((date) => ({
        date,
        listingId: listing.id,
        quantity: 1,
      }));
      const answerFor = (text: string) =>
        freeTextAnswer(line, listing.id, text);
      const startAt = (date: string) => `${date}T00:00:00Z`;
      const fieldOn = (date: string) =>
        `${fieldFor(line, listing)}_at${startAt(date)}`;
      const id = createdId(
        await api.post(CREATE, {
          answers: dates.map((date, position) => {
            const answer = answerFor(`Day ${position + 1}`);
            return {
              ...answer,
              line: { ...answer.line, start_at: startAt(date) },
            };
          }),
          lines,
          name: "Dated Buyer",
        }),
      );
      const [first, second] = dates;
      expect(await textareaValue(owner, id, fieldOn(first))).toBe("Day 1");
      expect(await textareaValue(owner, id, fieldOn(second))).toBe("Day 2");
      expect(
        (
          await api.put(`${CREATE}/${id}`, {
            answers: [answerFor("Ambiguous")],
          })
        ).status,
      ).toBe(400);
      const stored = v.parse(
        QUESTION_BOOKINGS,
        (await api.get(`/api/admin/questions/${line}/bookings`)).body,
      ).bookings;
      const secondLine = stored.find(
        ({ free_text }) => free_text === "Day 2",
      )?.line;
      expect(secondLine?.start_at).toBe(startAt(second));
      expect(
        (
          await api.put(`${CREATE}/${id}`, {
            answers: [
              { freeText: "API day 2", line: secondLine, questionId: line },
            ],
          })
        ).status,
      ).toBe(200);
      expect(await textareaValue(owner, id, fieldOn(first))).toBe("Day 1");
      expect(await textareaValue(owner, id, fieldOn(second))).toBe("API day 2");
      const saved = await owner.submit(
        edit(id),
        { [fieldOn(second)]: "Edited day 2" },
        `/admin/attendees/${id}`,
      );
      expect(saved.status).toBe(302);
      expect(await textareaValue(owner, id, fieldOn(first))).toBe("Day 1");
      expect(await textareaValue(owner, id, fieldOn(second))).toBe(
        "Edited day 2",
      );
      const cleared = await owner.submit(
        edit(id),
        { [fieldOn(first)]: "" },
        `/admin/attendees/${id}`,
      );
      expect(cleared.status).toBe(302);
      expect(await textareaValue(owner, id, fieldOn(first))).toBe("");
      expect(await textareaValue(owner, id, fieldOn(second))).toBe(
        "Edited day 2",
      );
    });

    test("refuses a wrong assignment, unit, or duplicate before touching the booking", async () => {
      const { api, discoA, discoB, owner } = await openDiscos();
      const line = await addQuestion(owner, "Listing note", "listing", discoA);
      const valid = freeTextAnswer(line, discoA.id, "Kept text");
      const lines = [discoA, discoB].map(({ id: listingId }) => ({
        listingId,
        quantity: 2,
      }));
      const id = createdId(
        await api.post(CREATE, {
          answers: [valid],
          lines,
          name: "Still Booked",
        }),
      );
      for (const answers of [
        [freeTextAnswer(line, discoB.id, "Wrong assignment")],
        [freeTextAnswer(line, discoA.id, "Wrong unit", 1)],
        [valid, { ...valid, freeText: "Duplicate" }],
      ]) {
        expect(
          (await api.put(`${CREATE}/${id}`, { answers, name: "Not saved" }))
            .status,
        ).toBe(400);
      }
      expect(
        (
          await api.put(`${CREATE}/${id}`, {
            answers: [valid],
            lines: [lines[1]],
            name: "Not saved",
          })
        ).status,
      ).toBe(400);
      expect(
        await textareaValue(owner, id, `${fieldFor(line, discoA)}_at`),
      ).toBe("Kept text");
      expect((await owner.get(edit(id))).html).toContain("Still Booked");
    });

    test("a hidden scoped answer survives saves in both admin surfaces", async () => {
      const { api, discoA, owner } = await openDiscos();
      const question = await addQuestion(
        owner,
        "Listing note",
        "listing",
        discoA,
      );
      const id = createdId(
        await api.post(CREATE, {
          answers: [freeTextAnswer(question, discoA.id, "Keep this answer")],
          lines: [{ listingId: discoA.id, quantity: 1 }],
          name: "Line Buyer",
        }),
      );
      const assignment = `/admin/questions/${question}`;
      const assign = (listingIds: string | null) =>
        owner.submit(assignment, { listingIds }, `${assignment}/listings`);
      expect((await assign(null)).status).toBe(302);
      const field = `${fieldFor(question, discoA)}_at`;
      expect(await textareaValue(owner, id, field)).toBeUndefined();
      expect((await api.put(`${CREATE}/${id}`, { answers: [] })).status).toBe(
        200,
      );
      expect(
        (
          await owner.submit(
            edit(id),
            { name: "Edited buyer" },
            `/admin/attendees/${id}`,
          )
        ).status,
      ).toBe(302);
      expect((await assign(String(discoA.id))).status).toBe(302);
      expect(await textareaValue(owner, id, field)).toBe("Keep this answer");
    });

    test("checks tickets against the desired quantity and preserves a dropped ticket's answer", async () => {
      const { api, discoA, owner } = await openDiscos();
      const question = await addQuestion(
        owner,
        "Ticket note",
        "quantity",
        discoA,
      );
      const ticket = freeTextAnswer(question, discoA.id, "Second ticket", 1);
      const firstField = `${fieldFor(question, discoA)}_at`;
      const secondField = `${fieldFor(question, discoA, { ticket: 2 })}_at`;
      const id = createdId(
        await api.post(CREATE, {
          lines: [{ listingId: discoA.id, quantity: 1 }],
          name: "Ticket Buyer",
        }),
      );
      const booking = `${CREATE}/${id}`;
      expect((await api.put(booking, { answers: [ticket] })).status).toBe(400);
      expect(
        (
          await api.put(booking, {
            answers: [ticket],
            lines: [{ listingId: discoA.id, quantity: 2 }],
          })
        ).status,
      ).toBe(200);
      const save = (fields: Record<string, string>) =>
        owner.submit(edit(id), fields, `/admin/attendees/${id}`);
      const rejected = await save({
        [firstField]: "Keep my draft",
        [secondField]: "Changed hidden ticket",
        qty0: "1",
      });
      expect(rejected.html).toContain(
        "Keep the saved answer for Ticket note (Disco A, ticket 2), or raise the quantity before you edit it.",
      );
      expect(rejected.html).toContain("Keep my draft");
      expect(rejected.html).toContain("Changed hidden ticket");
      expect(await textareaValue(owner, id, secondField)).toBe("Second ticket");
      expect(
        (await save({ [firstField]: "First ticket", qty0: "1" })).status,
      ).toBe(302);
      expect(await textareaValue(owner, id, secondField)).toBeUndefined();
      expect((await save({ qty0: "2" })).status).toBe(302);
      expect(await textareaValue(owner, id, firstField)).toBe("First ticket");
      expect(await textareaValue(owner, id, secondField)).toBe("Second ticket");
    });
  },
);
