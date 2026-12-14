/** How often a question asks. The add form sets it when the owner creates the
 * question, and nothing can change it afterwards. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import {
  addQuestion,
  openDiscos,
  withPupilName,
} from "#test/blackbox/bookings/discos.ts";
import { describeWithQuestions } from "#test-utils/feature-suites.ts";

const ASKS_EACH_LISTING = "This question asks: One per listing.";
const LIST = "/admin/questions";
const NEW = `${LIST}/new`;

/** A choice question at a level that only free text can take: its display,
 * its level, and the words for what it asks once for. */
const CHOICE_AT_EACH: [string, string, string][] = [
  ["radio", "listing", "listing"],
  ["select", "listing", "listing"],
  ["radio", "quantity", "ticket"],
];

describeWithQuestions("the answer level of a question", { db: true }, () => {
  it("the add form creates a question that asks once for each listing", async () => {
    const { owner, question } = await withPupilName(await openDiscos());

    const page = await owner.get(`/admin/questions/${question}`);

    expect(page.html).toContain(ASKS_EACH_LISTING);
  });

  it("the edit form refuses a changed level, and a plain save keeps the stored one", async () => {
    const { owner, question } = await withPupilName(await openDiscos());
    const path = `/admin/questions/${question}`;
    const edit = `${path}/edit`;

    const refused = await owner.submit(path, { answerLevel: "booking" }, edit);
    const saved = await owner.submit(path, {}, edit);

    expect(refused.status).toBe(400);
    expect(refused.html).toContain(t("questions.answer_level.locked"));
    expect(saved.status).toBe(302);
    expect((await owner.get(path)).html).toContain(ASKS_EACH_LISTING);
  });

  it("the add form names each level, and a question for the whole booking says so on its page", async () => {
    const discos = await openDiscos();
    const form = await discos.owner.get(NEW);
    const note = await addQuestion(discos.owner, "Note", "booking");

    const page = await discos.owner.get(`/admin/questions/${note}`);

    expect(form.html).toMatch(/<option value="booking"[^>]*>One per order</);
    expect(form.html).toMatch(/<option value="listing"[^>]*>One per listing</);
    expect(page.html).toContain("This question asks: One per order.");
  });

  it("the add form refuses an unknown answer level", async () => {
    const { owner } = await openDiscos();
    const refused = await owner.submit(
      NEW,
      { answerLevel: "seat", displayType: "free_text", text: "Seat note" },
      LIST,
    );

    expect(refused.status).toBe(302);
    const location = refused.location;
    if (location === null) throw new Error("The form did not redirect.");
    expect(new URL(location, "https://localhost").pathname).toBe(NEW);
    const page = await owner.get(location);
    expect(page.html).toContain(
      "Ask must be one per order, one per listing, or one per item.",
    );
  });

  for (const [displayType, answerLevel, each] of CHOICE_AT_EACH) {
    it(`the add form refuses a ${displayType} question that asks once for each ${each}`, async () => {
      const { owner } = await openDiscos();
      const refused = await owner.submit(
        NEW,
        { answerLevel, displayType, text: "Shirt size" },
        LIST,
      );

      const location = refused.location;
      if (location === null) throw new Error("The form did not redirect.");
      const page = await owner.get(location);
      expect(page.html).toContain(
        "Only a free-text question can ask once for each listing or item. Choose free text, or ask one per order.",
      );
      expect((await owner.get(LIST)).html).not.toContain("Shirt size");
    });

    it(`the API refuses a ${displayType} question that asks once for each ${each}`, async () => {
      const { api } = await openDiscos();
      const refused = await api.post("/api/admin/questions", {
        answer_level: answerLevel,
        display_type: displayType,
        text: "Shirt size",
      });

      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({
        error:
          "Only a free-text question can ask once for each listing or item. Choose free text, or ask one per order.",
      });
    });
  }
});
