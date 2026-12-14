/** A blank free text in the admin API clears that answer, as an empty field
 * does on the Edit tab. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  addQuestion,
  fieldFor,
  openDiscos,
} from "#test/blackbox/bookings/discos.ts";
import type { App } from "#test/blackbox/driver.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const CREATED = v.object({ attendee: v.object({ id: v.number() }) });

const editHtml = async (owner: App, id: number) =>
  (await owner.get(`/admin/attendees/${id}/edit`)).html;

const textareaText = (html: string, field: string) =>
  html.match(
    new RegExp(
      `<textarea[^>]* name="${field}"[^>]*>\\n?([\\s\\S]*?)</textarea>`,
    ),
  )?.[1];

const inputValue = (html: string, field: string) =>
  html.match(
    new RegExp(`<input[^>]* name="${field}"[^>]* value="([^"]*)"`),
  )?.[1];

describeWithEnv("blank answers in the admin API", { db: true }, () => {
  it("clears a listing answer, then a booking answer, with blank text", async () => {
    const { api, discoA, owner } = await openDiscos();
    const line = await addQuestion(owner, "Listing note", "listing", discoA);
    const booking = await addQuestion(owner, "Booking note", "booking", discoA);
    const created = await api.post("/api/admin/attendees", {
      answers: [
        { freeText: "Ava", line: { listing_id: discoA.id }, questionId: line },
        { freeText: "Call first", questionId: booking },
      ],
      lines: [{ listingId: discoA.id, quantity: 1 }],
      name: "Clear Buyer",
    });
    const id = v.parse(CREATED, created.body).attendee.id;
    const path = `/api/admin/attendees/${id}`;
    const lineField = `${fieldFor(line, discoA)}_at`;

    const lineCleared = await api.put(path, {
      answers: [
        { freeText: "  ", line: { listing_id: discoA.id }, questionId: line },
      ],
    });

    expect(lineCleared.status).toBe(200);
    const afterLine = await editHtml(owner, id);
    expect(textareaText(afterLine, lineField)).toBe("");
    expect(inputValue(afterLine, `question${booking}`)).toBe("Call first");

    const bookingCleared = await api.put(path, {
      answers: [{ freeText: "", questionId: booking }],
    });

    expect(bookingCleared.status).toBe(200);
    expect(inputValue(await editHtml(owner, id), `question${booking}`)).toBe(
      "",
    );
  });
});
