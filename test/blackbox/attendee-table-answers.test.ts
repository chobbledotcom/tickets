/** The attendee table shows the answers that a question asks once for each
 * listing, and marks a changed one. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import {
  addQuestion,
  datedBuyer,
  fieldFor,
  openDailyFair,
  openDiscos,
  textOf,
} from "#test/blackbox/discos.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const CREATED = v.object({ attendee: v.object({ id: v.number() }) });

/** The text of each Answers cell, in row order. */
const answerCells = (html: string): string[] =>
  [...html.matchAll(/<td class="answers-cell"[^>]*>(.*?)<\/td>/gs)].map(
    ([, cell]) => textOf(cell ?? "").trim(),
  );

describeWithEnv("listing answers in the attendee table", { db: true }, () => {
  test("shows a listing answer, then marks it changed after an edit", async () => {
    const { api, discoA, owner } = await openDiscos();
    const line = await addQuestion(owner, "Pupil name", "listing", discoA);
    const created = await api.post("/api/admin/attendees", {
      answers: [
        { freeText: "Ava", line: { listing_id: discoA.id }, questionId: line },
      ],
      lines: [{ listingId: discoA.id, quantity: 1 }],
      name: "Table Buyer",
    });
    const id = v.parse(CREATED, created.body).attendee.id;
    const listingPage = async () =>
      textOf((await owner.get(`/admin/listing/${discoA.id}/attendees`)).html);

    expect(await listingPage()).toContain("Ava");
    expect(await listingPage()).not.toContain("(changed)");

    const edited = await owner.submit(
      `/admin/attendees/${id}/edit`,
      { [`${fieldFor(line, discoA)}_at`]: "Ava Lee" },
      `/admin/attendees/${id}`,
    );

    expect(edited.status).toBe(302);
    expect(await listingPage()).toContain("Ava Lee (changed)");
  });

  test("shows a booking answer when no question asks for each listing", async () => {
    const { api, discoA, owner } = await openDiscos();
    const note = await addQuestion(owner, "Booking note", "booking", discoA);
    await api.post("/api/admin/attendees", {
      answers: [{ freeText: "Call first", questionId: note }],
      lines: [{ listingId: discoA.id, quantity: 1 }],
      name: "Note Buyer",
    });

    const page = await owner.get(`/admin/listing/${discoA.id}/attendees`);

    expect(textOf(page.html)).toContain("Call first");
  });

  test("shows on each date's row only the answer given for that date", async () => {
    const { api, fair, owner, question } = await openDailyFair(
      "Pupil name",
      "listing",
    );
    const created = await api.post(
      "/api/admin/attendees",
      datedBuyer(question, fair),
    );
    expect(created.status).toBe(201);

    const page = await owner.get(`/admin/listing/${fair.id}/attendees`);

    expect(answerCells(page.html)).toEqual(["Day 1", "Day 2"]);
  });
});
