import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import {
  followTo,
  openBareApiShop,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import { addThroughForm } from "#test/blackbox/shop-subjects.ts";
import { inputNamed } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runWrite } from "#test-utils/raw-db.ts";
import { racedBy } from "#test-utils/record-queries.ts";
import { featureSetting } from "#test-utils/settings.ts";

const LIST = "/admin/modifiers";
const NEW = `${LIST}/new`;
const REFUSAL = "Turn on Questions before you choose Question answer.";
const ANSWER = { calcValue: "5", maxPerOrder: "2", trigger: "answer" };

const modifierShop = async () => {
  const { app, csrfToken } = await openBareApiShop();
  await toggleFeature(app, csrfToken, "modifiers", true);
  return {
    app,
    questions: (on: boolean) => toggleFeature(app, csrfToken, "questions", on),
  };
};

describeWithEnv("Question answer modifier trigger", { db: true }, () => {
  it("hides the unavailable choice and refuses new assignments", async () => {
    const { app } = await modifierShop();
    const form = await app.get(NEW);
    expect(form.status).toBe(200);
    expect(form.html).not.toContain('value="answer"');
    expect(form.html).not.toContain('name="maxPerOrder"');

    const refused = await app.submitPage(form, LIST, {
      ...ANSWER,
      name: "Needs Questions",
    });
    await followTo(app, refused, NEW, REFUSAL, "error");
    expect((await app.get(LIST)).html).not.toContain("Needs Questions");

    const id = await addThroughForm(app, LIST, {
      calcValue: "5",
      code: "SUMMER",
      name: "Existing promo code",
      trigger: "code",
    });
    const edit = `${LIST}/${id}/edit`;
    const rejectedEdit = await app.submit(edit, ANSWER);
    expect(rejectedEdit.status).toBe(400);
    expect(rejectedEdit.html).toContain(REFUSAL);
    const promoCode = '<option value="code" selected>';
    expect(rejectedEdit.html).toContain(promoCode);
    expect((await app.get(edit)).html).toContain(promoCode);
  });

  it("keeps the saved answer choice and cap after Questions is turned off", async () => {
    const { app, questions } = await modifierShop();
    await questions(true);
    expect((await app.get(NEW)).html).toContain('value="answer"');
    const id = await addThroughForm(app, LIST, { ...ANSWER, name: "Size fee" });
    await questions(false);
    const edit = `${LIST}/${id}/edit`;
    const form = await app.get(edit);
    expect(form.html).toContain('<option value="answer" selected>');
    expect(inputNamed(form.html, "maxPerOrder")).toContain('value="2"');
    const renamed = await app.submitPage(form, edit, {
      name: "Large size fee",
    });
    expect(renamed.status).toBe(302);

    const saved = await app.get(edit);
    expect(inputNamed(saved.html, "name")).toContain('value="Large size fee"');
    expect(saved.html).toContain('<option value="answer" selected>');
    expect(inputNamed(saved.html, "maxPerOrder")).toContain('value="2"');
  });

  it("refuses a new answer trigger if Questions turns off before the write", async () => {
    const { app, questions } = await modifierShop();
    await questions(true);
    const form = await app.get(NEW);
    const { enabled_features: features } = featureSetting(
      "modifiers",
      "apiKeys",
    );
    const name = "Choice from an old form";
    const refused = await racedBy(
      () =>
        runWrite(sql`UPDATE settings SET value = ${features}
          WHERE key = ${CONFIG_KEYS.ENABLED_FEATURES}`),
      () => app.submitPage(form, LIST, { ...ANSWER, name }),
    );
    await followTo(app, refused, NEW, REFUSAL, "error");
    expect((await app.get(LIST)).html).not.toContain(name);
  });
});
