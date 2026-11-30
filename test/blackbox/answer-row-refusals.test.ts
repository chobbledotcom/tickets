import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import {
  type AnswerLevel,
  addQuestion,
  fieldFor,
  openDiscos,
  textOf,
} from "#test/blackbox/discos.ts";
import type { App } from "#test/blackbox/driver.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const CREATED = v.object({ attendee: v.object({ id: v.number() }) });

/** The longest answer that a listing answer takes. */
const LIMIT = 10240;

/** A shop with a daily listing, Daily Fair, of up to five places, and a
 * question asked on it. */
const openDailyFair = async (text: string, level: AnswerLevel) => {
  const shop = await openDiscos();
  const fair = await addListing(shop.api, {
    listing_type: "daily",
    max_attendees: 10,
    max_quantity: 5,
    name: "Daily Fair",
  });
  const question = await addQuestion(shop.owner, text, level, fair);
  return { ...shop, fair, question };
};

const openBooking = async () => {
  const shop = await openDiscos();
  const { api, discoA, owner } = shop;
  const line = await addQuestion(owner, "Listing note", "listing", discoA);
  const id = await addBooking(api, discoA, { name: "Keep this booking" });
  return { ...shop, id, line };
};

/** The text that the Edit tab shows after a save with these fields. */
const editReply = async (
  owner: App,
  id: number,
  fields: Record<string, string>,
) => {
  const reply = await owner.submit(
    `/admin/attendees/${id}/edit`,
    { name: "Do not save this", ...fields },
    `/admin/attendees/${id}`,
  );
  return textOf(reply.html);
};

const textareaText = async (owner: App, id: number, field: string) =>
  (await owner.get(`/admin/attendees/${id}/edit`)).html.match(
    new RegExp(
      `<textarea[^>]* name="${field}"[^>]*>\\n?([\\s\\S]*?)</textarea>`,
    ),
  )?.[1];

describeWithEnv("refusals of scoped answer edits", { db: true }, () => {
  test("refuses a booking note with line coordinates and a line note that is not text", async () => {
    const { api, discoA, id, line, owner } = await openBooking();
    const booking = await addQuestion(owner, "Booking note", "booking");
    const path = `/api/admin/attendees/${id}`;
    for (const [questionId, freeText, error] of [
      [
        booking,
        "Do not save this",
        "answers[0] names a booking question, which does not take booking row fields",
      ],
      [line, 5, "answers[0].freeText must be text"],
    ] as const) {
      const response = await api.put(path, {
        answers: [{ freeText, line: { listing_id: discoA.id }, questionId }],
        name: "Do not save this",
      });
      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ error });
    }
    expect((await owner.get(`/admin/attendees/${id}/edit`)).html).toContain(
      "Keep this booking",
    );
  });

  test("refuses an API answer for a listing that the booking does not have", async () => {
    const { api, discoB, id, line } = await openBooking();
    const response = await api.put(`/api/admin/attendees/${id}`, {
      answers: [
        {
          freeText: "Not booked",
          line: { listing_id: discoB.id },
          questionId: line,
        },
      ],
    });
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      error: "answers[0].line does not name a booked row",
    });
  });

  test("refuses a form that sends an answer for a row that the booking does not have", async () => {
    const { discoB, id, line, owner } = await openBooking();
    const field = `${fieldFor(line, discoB)}_at`;
    expect(
      await editReply(owner, id, { [field]: "Do not file this answer" }),
    ).toContain(
      "This attendee has no booked listing that asks this question: Listing note. Reload the page and try again.",
    );
    expect((await owner.get(`/admin/attendees/${id}/edit`)).html).toContain(
      "Keep this booking",
    );
  });

  test("refuses an Edit tab answer for a question that the attendee is not asked, without its field name", async () => {
    const { discoA, id, owner } = await openBooking();
    const field = `${fieldFor(999_999, discoA)}_at`;
    const reply = await editReply(owner, id, { [field]: "Not asked" });
    expect(reply).toContain(
      "One answer is for a question that this attendee is not asked. Reload the page and try again.",
    );
    expect(reply).not.toContain(field);
  });

  test("refuses an Edit tab answer that is too long", async () => {
    const { discoA, id, line, owner } = await openBooking();
    const field = `${fieldFor(line, discoA)}_at`;
    expect(
      await editReply(owner, id, { [field]: "x".repeat(LIMIT + 1) }),
    ).toContain("Answer is too long: Listing note");
    expect(await textareaText(owner, id, field)).toBe("");
  });

  test("refuses two changed answers for dated rows that a new date puts on one row", async () => {
    const {
      api,
      fair: listing,
      owner,
      question: line,
    } = await openDailyFair("Listing note", "listing");
    const startAt = (date: string) => `${date}T00:00:00Z`;
    const dates = ["2027-01-02", "2027-01-04"];
    const created = await api.post("/api/admin/attendees", {
      answers: dates.map((date, position) => ({
        freeText: `Day ${position + 1}`,
        line: { listing_id: listing.id, start_at: startAt(date) },
        questionId: line,
      })),
      lines: dates.map((date) => ({
        date,
        listingId: listing.id,
        quantity: 1,
      })),
      name: "Dated Buyer",
    });
    const id = v.parse(CREATED, created.body).attendee.id;
    const fieldOn = (date: string) =>
      `${fieldFor(line, listing)}_at${startAt(date)}`;
    const [first = "", second = ""] = dates;
    expect(
      await editReply(owner, id, {
        [fieldOn(first)]: "New 1",
        [fieldOn(second)]: "New 2",
        startDate: "2027-01-06",
      }),
    ).toContain(
      "Two answers are for the same listing after this change: Listing note. Change only one of them.",
    );
    expect(await textareaText(owner, id, fieldOn(first))).toBe("Day 1");
  });

  test("saves the answer of a listing that the same Edit tab save adds", async () => {
    const { discoB, id, owner } = await openBooking();
    const question = await addQuestion(owner, "Any listing note", "listing");
    const field = `${fieldFor(question, discoB)}_at`;
    const reply = await owner.submit(
      `/admin/attendees/${id}/edit`,
      { [field]: "Added with the listing", qty1: "1" },
      `/admin/attendees/${id}`,
    );
    expect(reply.status).toBe(302);
    expect(await textareaText(owner, id, field)).toBe("Added with the listing");
  });

  test("offers to delete the answers of removed listings only when a row holds one", async () => {
    const { discoA, id, line, owner } = await openBooking();
    const path = `/admin/attendees/${id}/edit`;
    const offer = 'name="delete_removed_answers"';

    expect((await owner.get(path)).html).not.toContain(offer);
    const saved = await owner.submit(
      path,
      { [`${fieldFor(line, discoA)}_at`]: "Ava" },
      `/admin/attendees/${id}`,
    );

    expect(saved.status).toBe(302);
    expect((await owner.get(path)).html).toContain(offer);
  });

  test("refuses an API answer whose line it cannot read", async () => {
    const { api, id, line } = await openBooking();

    const refused = await api.put(`/api/admin/attendees/${id}`, {
      answers: [{ freeText: "Ava", line: { listing_id: 0 }, questionId: line }],
    });

    expect([refused.status, refused.body]).toEqual([
      400,
      {
        error:
          "answers[0].line needs a listing_id and valid booking row fields",
      },
    ]);
  });

  test("refuses an Edit tab booking answer that is too long", async () => {
    const { id, owner } = await openBooking();
    const booking = await addQuestion(owner, "Booking note", "booking");

    expect(
      await editReply(owner, id, {
        [`question${booking}`]: "x".repeat(LIMIT + 1),
      }),
    ).toContain("Answer is too long: Booking note");
  });

  test("an edit to a removed ticket on a dated line names the ticket and its date", async () => {
    const { api, fair, owner, question } = await openDailyFair(
      "Ticket note",
      "quantity",
    );
    const startAt = "2027-01-02T00:00:00Z";
    const answer = (freeText: string, ticket: number) => ({
      freeText,
      line: { listing_id: fair.id, start_at: startAt, ticket },
      questionId: question,
    });
    const created = await api.post("/api/admin/attendees", {
      answers: [answer("Ava", 0), answer("Amy", 1)],
      lines: [{ date: "2027-01-02", listingId: fair.id, quantity: 2 }],
      name: "Fair Buyer",
    });
    const { id } = v.parse(CREATED, created.body).attendee;
    const secondTicket = `${fieldFor(question, fair, { ticket: 2 })}_at${startAt}`;

    expect(
      await editReply(owner, id, { qty0: "1", [secondTicket]: "Bea" }),
    ).toContain(
      "Keep the saved answer for Ticket note (Daily Fair, Saturday 2 January 2027, ticket 2), or raise the quantity before you edit it.",
    );
  });
});
