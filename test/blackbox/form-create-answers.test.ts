/** An attendee that the admin form creates keeps a record of the questions
 * the booking was asked, the same as an API create. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import {
  addQuestion,
  attendeeIds,
  fieldFor,
  openDiscos,
  textOf,
} from "#test/blackbox/discos.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("answers of a form-created attendee", { db: true }, () => {
  test("shows a listing answer given after the create as a change from no answer", async () => {
    const shop = await openDiscos();
    const { api, discoA, owner } = shop;
    const line = await addQuestion(owner, "Listing note", "listing", discoA);
    const form = (await owner.get("/admin/attendees/new")).html;
    const index = form.match(
      new RegExp(`name="lineListing(\\d+)"[^>]* value="${discoA.id}"`),
    )?.[1];
    const created = await owner.submit("/admin/attendees/new", {
      name: "Form Buyer",
      [`qty${index}`]: "1",
    });
    expect(created.status).toBe(302);
    const [id = 0] = await attendeeIds(api, discoA);
    const attendee = `/admin/attendees/${id}`;

    const edited = await owner.submit(
      `${attendee}/edit`,
      { [`${fieldFor(line, discoA)}_at`]: "Ava" },
      attendee,
    );

    expect(edited.status).toBe(302);
    expect(textOf((await owner.get(attendee)).html)).toContain(
      "Listing note (Disco A) Ava Changed. At booking: no answer.",
    );
  });
});
