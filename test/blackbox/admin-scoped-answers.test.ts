import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import {
  addGlowPack,
  addPartyPack,
  addQuestion,
  attendeeIds,
  fieldFor,
  openDiscos,
  textOf,
  withPupilName,
} from "#test/blackbox/discos.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { configureTestEmail } from "#test-utils/email.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";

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

/** A folded child's answer level, and the places that each line books. */
const FOLDED_CHILD_ORDERS = [
  ["listing", 1],
  ["quantity", 2],
] as const;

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

    for (const [level, quantity] of FOLDED_CHILD_ORDERS) {
      test(`creates a folded child's ${level} answer with an inferred or explicit parent`, async () => {
        const shop = await openDiscos();
        const { api, discoA, discoB, owner } = shop;
        const child = await addGlowPack(shop, [discoA]);
        const question = await addQuestion(owner, "Child note", level, child);
        const answer = freeTextAnswer(
          question,
          child.id,
          "Kept child text",
          quantity - 1,
        );
        const lines = [discoA, discoB, child].map(({ id: listingId }) => ({
          listingId,
          quantity,
        }));
        const createWithParent = (parent_listing_id: number) =>
          api.post(CREATE, {
            answers: [
              { ...answer, line: { ...answer.line, parent_listing_id } },
            ],
            lines,
            name: "Child Buyer",
          });

        expect((await createWithParent(0)).status).toBe(400);
        expect((await createWithParent(discoB.id)).status).toBe(400);
        const inferred = createdId(
          await api.post(CREATE, {
            answers: [answer],
            lines,
            name: "Child Buyer",
          }),
        );
        const explicit = createdId(await createWithParent(discoA.id));
        const path = { parent: discoA, ticket: quantity };
        const field = `${fieldFor(question, child, path)}_at`;
        expect(await textareaValue(owner, inferred, field)).toBe(
          "Kept child text",
        );
        expect(await textareaValue(owner, explicit, field)).toBe(
          "Kept child text",
        );
      });
    }

    test("keeps folded child answers separate through merge, Edit, export, and resend", async () => {
      const shop = await openDiscos();
      const { api, discoA, owner } = shop;
      const child = await addGlowPack(shop, [discoA]);
      const pack = await addPartyPack(shop, [discoA]);
      const question = await addQuestion(owner, "Child note", "listing", child);
      const publicField = fieldFor(question, child, { parent: discoA });
      const path = `/ticket/${pack.slug}`;
      const buyer = createApp(inProcess);
      const contact = { email: "buyer@example.com", name: "Package Buyer" };
      expect((await buyer.get(path)).html).toContain(`name="${publicField}"`);
      expect(
        (
          await buyer.submit(path, {
            ...contact,
            [`packageQuantity${pack.id}`]: "1",
            [publicField]: "Packaged note",
          })
        ).status,
      ).toBe(302);
      const [id = 0] = await attendeeIds(api, child);
      expect(id).toBeGreaterThan(0);

      const sourceToken = "folded-child-standalone";
      const standalone = freeTextAnswer(question, child.id, "Standalone note");
      createdId(
        await api.post(CREATE, {
          ...contact,
          answers: [standalone],
          lines: [discoA, child].map(({ id: listingId }) => ({
            listingId,
            quantity: 1,
          })),
          ticketToken: sourceToken,
        }),
      );
      const attendee = `/admin/attendees/${id}`;
      const merged = await owner.submit(
        `${attendee}/actions?token=${sourceToken}`,
        {},
        `${attendee}/merge`,
      );
      expect(merged.status).toBe(302);

      const saved = v.parse(
        QUESTION_BOOKINGS,
        (await api.get(`/api/admin/questions/${question}/bookings`)).body,
      ).bookings;
      const slot = (package_group_id: number) => ({
        listing_id: child.id,
        package_group_id,
        parent_listing_id: discoA.id,
        start_at: null,
        ticket: 0,
      });
      expect(saved).toHaveLength(2);
      expect(saved).toContainEqual({
        free_text: "Packaged note",
        line: slot(pack.id),
      });
      expect(saved).toContainEqual({
        free_text: "Standalone note",
        line: slot(0),
      });
      const update = (answers: Record<string, unknown>[]) =>
        api.put(`${CREATE}/${id}`, { answers });
      expect((await update([standalone])).status).toBe(400);
      const patched = await update([
        {
          freeText: "Package API note",
          line: slot(pack.id),
          questionId: question,
        },
        {
          freeText: "Standalone API note",
          line: { ...standalone.line, package_group_id: 0 },
          questionId: question,
        },
      ]);
      expect(patched.status).toBe(200);

      const packagedField = `${fieldFor(question, child, { packageId: pack.id, parent: discoA })}_at`;
      const standaloneField = `${publicField}_at`;
      expect(await textareaValue(owner, id, packagedField)).toBe(
        "Package API note",
      );
      expect(await textareaValue(owner, id, standaloneField)).toBe(
        "Standalone API note",
      );
      const edited = await owner.submit(
        edit(id),
        { [packagedField]: "Package Edit note" },
        attendee,
      );
      expect(edited.status).toBe(302);

      const exported = await owner.get(`/admin/listing/${child.id}/export`);
      expect(exported.status).toBe(200);
      const notes = exported.html
        .trim()
        .split("\n")
        .slice(1)
        .map((line) => line.trimEnd().split(",").at(-1));
      expect(notes.toSorted()).toEqual([
        "Package Edit note",
        "Standalone API note",
      ]);

      await configureTestEmail();
      using fetched = stubFetch(() => new Response("{}"));
      const resend = `${attendee}/resend-notification`;
      expect(
        (await owner.submit(resend, { confirmIdentifier: contact.name }))
          .status,
      ).toBe(302);
      const mailed = fetched.calls
        .map(
          ({ args }) =>
            JSON.parse(String((args[1] as RequestInit | undefined)?.body)) as {
              text?: string;
              to?: string[];
            },
        )
        .filter((body) => body.to?.[0] === contact.email);
      const sent = mailed.at(-1)?.text ?? "";
      expect(sent.split("Package Edit note")).toHaveLength(2);
      expect(sent.split("Standalone API note")).toHaveLength(2);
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
      const history = textOf((await owner.get(`/admin/attendees/${id}`)).html);
      expect(history).toContain(
        "No answer Changed. At booking: &quot;Day 1&quot;.",
      );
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
      expect((await owner.get(edit(id))).html).not.toContain(`name="${field}"`);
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
      const shop = await withPupilName(
        await openDiscos(),
        undefined,
        "quantity",
      );
      const { api, discoA, owner, question: asked } = shop;
      const ticket = freeTextAnswer(asked, discoA.id, "Second ticket", 1);
      const firstField = `${fieldFor(asked, discoA)}_at`;
      const secondField = `${fieldFor(asked, discoA, { ticket: 2 })}_at`;
      const id = createdId(
        await api.post(CREATE, {
          lines: [{ listingId: discoA.id, quantity: 1 }],
          name: "Ticket Buyer",
        }),
      );
      const booking = `${CREATE}/${id}`;
      expect((await api.put(booking, { answers: [ticket] })).status).toBe(400);
      const raised = [{ listingId: discoA.id, quantity: 2 }];
      expect(
        (await api.put(booking, { answers: [ticket], lines: raised })).status,
      ).toBe(200);
      const save = (fields: Record<string, string>) =>
        owner.submit(edit(id), fields, `/admin/attendees/${id}`);
      const rejected = await save({
        [firstField]: "Keep my draft",
        [secondField]: "Changed hidden ticket",
        qty0: "1",
      });
      expect(rejected.html).toContain(
        "Pupil name (Disco A, ticket 2) is for a ticket that you removed. To remove the ticket, put its answer back as it was and save. Then click Delete these answers in the warning. To edit the answer, keep the ticket booked.",
      );
      expect(rejected.html).toContain("Keep my draft");
      expect(rejected.html).toContain("Changed hidden ticket");
      expect(await textareaValue(owner, id, secondField)).toBe("Second ticket");
      expect(
        (await save({ [firstField]: "First ticket", qty0: "1" })).status,
      ).toBe(302);
      expect((await owner.get(edit(id))).html).not.toContain(
        `name="${secondField}"`,
      );
      expect((await save({ qty0: "2" })).status).toBe(302);
      expect(await textareaValue(owner, id, firstField)).toBe("First ticket");
      expect(await textareaValue(owner, id, secondField)).toBe("Second ticket");
    });
  },
);
