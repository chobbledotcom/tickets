import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import {
  addQuestion,
  fieldFor,
  openDiscos,
  textOf,
} from "#test/blackbox/discos.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const openBooking = async () => {
  const shop = await openDiscos();
  const { api, discoA, owner } = shop;
  const line = await addQuestion(owner, "Listing note", "listing", discoA);
  const id = await addBooking(api, discoA, { name: "Keep this booking" });
  return { ...shop, id, line };
};

describeWithEnv("refusals of scoped answer edits", { db: true }, () => {
  test("refuses a booking note with line coordinates and a line note with blank text", async () => {
    const { api, discoA, id, line, owner } = await openBooking();
    const booking = await addQuestion(owner, "Booking note", "booking");
    const path = `/api/admin/attendees/${id}`;
    for (const [questionId, freeText, error] of [
      [
        booking,
        "Do not save this",
        "answers[0] names a booking question, which does not take booking row fields",
      ],
      [line, "  ", "answers[0].freeText must be non-empty text"],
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

  test("refuses a form that sends an answer for a row that the booking does not have", async () => {
    const { discoB, id, line, owner } = await openBooking();
    const path = `/admin/attendees/${id}/edit`;
    const field = `${fieldFor(line, discoB)}_at`;
    const reply = await owner.submit(
      path,
      { [field]: "Do not file this answer", name: "Do not save this" },
      `/admin/attendees/${id}`,
    );
    expect(textOf(reply.html)).toContain(
      "You did not book this, so clear its answer: Listing note",
    );
    expect((await owner.get(path)).html).toContain("Keep this booking");
  });
});
