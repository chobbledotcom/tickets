/** The booking form asks only the questions for the whole booking. A question
 * that asks once for each listing takes its answers through the admin API. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { addQuestion, attendeeIds, openDiscos } from "#test/blackbox/discos.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv(
  "the booking form and a question for each listing",
  { db: true },
  () => {
    test("shows no field for the question, and books without an answer", async () => {
      const shop = await openDiscos();
      const { api, discoA, owner } = shop;
      await addQuestion(owner, "Pupil name", "listing", discoA);
      const note = await addQuestion(owner, "Booking note", "booking", discoA);
      const buyer = createApp(inProcess);
      const path = `/ticket/${discoA.slug}`;

      const page = await buyer.get(path);
      const sent = await buyer.submit(path, {
        email: "pta@example.com",
        name: "PTA Parent",
        [`quantity${discoA.id}`]: "1",
        [`question${note}`]: "Call first",
      });

      expect(page.html).toContain("Booking note");
      expect(page.html).not.toContain("Pupil name");
      expect(sent.status).toBe(302);
      expect(await attendeeIds(api, discoA)).toHaveLength(1);
    });
  },
);
