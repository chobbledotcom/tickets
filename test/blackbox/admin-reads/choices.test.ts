import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addAttribute, reselect } from "#test/blackbox/attributes/support.ts";
import {
  ADMIN_QUESTIONS,
  addAnswerApi,
  createQuestionApi,
} from "#test/blackbox/questions/support.ts";
import { checkboxValues } from "#test/blackbox/record-pages.ts";
import { addedThrough, openShop } from "#test/blackbox/seed.ts";
import { followTo, formToken } from "#test/blackbox/settings.ts";
import {
  seedAnswer,
  seedAttribute,
  seedAttributeOption,
  seedQuestion,
} from "#test/blackbox/shop-subjects.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { laggingReplica } from "#test-utils/raw-db.ts";
import { adminReadShop, checkAdminPage } from "./shop.ts";

const expectChecked = (html: string, name: string, ...ids: number[]) =>
  expect(checkboxValues(html, name).checked).toEqual(ids.map(String));

describeWithEnv("assignment reads", { db: true, triggers: true }, () => {
  for (const [parent, child, create, add, message] of [
    ["questions", "answers", seedQuestion, seedAnswer, "Answer moved"],
    [
      "attributes",
      "options",
      seedAttribute,
      seedAttributeOption,
      "Option moved",
    ],
  ] as const) {
    it(`uses current ${child} for edits, moves and deletions under replica lag`, async () => {
      const { api, app } = await openShop();
      const csrfToken = await formToken(app);
      const id = await create(api, "Size");
      const first = await add(api, id, "Small");
      const list = `/admin/${parent}/${id}`;
      const path = `${list}/${child}`;
      using _lag = laggingReplica();
      const remove = `${path}/${first}/delete`;
      const page = await app.get(remove);
      expect(page.html).toContain("Small");

      const second = await add(api, id, "Large");
      const edit = `${path}/${second}/edit`;
      expect((await app.get(edit)).html).toContain('value="Large"');
      const moved = await app.postRaw(`${path}/${second}/move-before`, {
        anchor: String(first),
        csrfToken,
      });
      await followTo(app, moved, list, message);
      const confirm = { confirmIdentifier: "Small" };
      expect((await app.submitPage(page, remove, confirm)).status).toBe(302);
      expect((await app.submitPage(page, remove, confirm)).status).toBe(404);
    });
  }

  it("shows the latest selection total on Edit answer and Recalculate", async () => {
    const { api, app } = await openShop();
    const question = await seedQuestion(api, "Colour");
    const answer = await seedAnswer(api, question, "Blue");
    const path = `${ADMIN_QUESTIONS}/${question}/answers/${answer}`;
    const edit = `${path}/edit`;
    const recalculate = `${path}/recalculate`;
    using _lag = laggingReplica();
    const page = await app.get(edit);
    expect((await app.get(recalculate)).html).toContain("<td>0</td>");
    await app.submitPage(page, edit, { timesSelected: "8" });
    expect((await app.get(edit)).html).toContain("<strong>8</strong>");
    expect((await app.get(recalculate)).html).toContain("<td>8</td>");
  });

  it("shows site-wide and direct questions but only the linked listings on a question", async () => {
    const { api, app, check, day } = await adminReadShop();
    const all = await createQuestionApi(api, {
      assign_all: true,
      display_type: "free_text",
      text: "Any allergies?",
    });
    const meal = await createQuestionApi(api, {
      display_type: "radio",
      text: "Choose a meal",
    });
    await check(ADMIN_QUESTIONS, 2, 'title="">0</td>', 'title="All">2</td>');
    await addAnswerApi(api, meal.id, "Pasta");
    await addAnswerApi(api, meal.id, "Soup");
    const path = `${ADMIN_QUESTIONS}/${meal.id}`;
    await app.submit(path, { listingIds: String(day.id) }, `${path}/listings`);
    await check(
      ADMIN_QUESTIONS,
      2,
      'title="All">2</td>',
      'title="Day ticket">1</td>',
      '<td class="col-quantity">2</td>',
    );
    const tab = await check(
      `/admin/listing/${day.id}/questions`,
      2,
      "Any allergies?",
      "Pasta",
    );
    expectChecked(tab, "questionIds", all.id, meal.id);
    const detail = await check(path, 3, "Day ticket", "Night ticket", "Pasta");
    expectChecked(detail, "listingIds", day.id);
    const refused = await app.submit(path, { text: "" }, `${path}/edit`);
    expect(refused.status).toBe(400);
    expect(refused.html).toContain("Pasta");
    expectChecked(refused.html, "listingIds", day.id);
  });

  it("keeps the selected answers beside each modifier's own scope", async () => {
    const { api, app, check, group, night } = await adminReadShop();
    const size = await createQuestionApi(api, {
      display_type: "select",
      text: "Size?",
    });
    const { answers } = await addAnswerApi(api, size.id, "Large");
    const answer = answers[0]!.id;
    const root = "/admin/modifiers";
    for (const [scope, field, target, label] of [
      ["listings", "listingIds", night.id, "Night ticket"],
      ["groups", "groupIds", group, "Exhibition"],
    ] as const) {
      const fields = {
        calcValue: "2",
        name: `Size fee for ${scope}`,
        scope,
        trigger: "answer",
      };
      const id = await addedThrough(app, root, () =>
        app.submit(`${root}/new`, fields, root),
      );
      const path = `${root}/${id}`;
      const edit = `${path}/edit`;
      await app.submit(edit, { [field]: String(target) }, `${path}/links`);
      await app.submit(edit, { answerIds: String(answer) }, `${path}/answers`);
      const page = await check(
        edit,
        3,
        label,
        "Size? — Large",
        "Add money change",
        `href="/admin/ledger/modifier/${id}"`,
      );
      expectChecked(page, field, target);
      expectChecked(page, "answerIds", answer);
    }
  });

  it("shows the same option on each record and all three records on the attribute", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    await app.submit("/admin/features/attributes", { enabled: "true" });
    const shared = await addAttribute(api, "Priority", "High", "all");
    const selected = { attribute_option_ids: [shared.optionId] };
    const item = await addItem(api, itemBody(room, selected));
    const location = await addLocation(api, ["bin", "B2"], selected);
    await reselect(api, listing, [shared]);
    const check = checkAdminPage(app);
    for (const [path, limit] of [
      [`listing/${listing.id}`, 2],
      [`stock/items/${item.id}`, 3],
      [`stock/locations/${location.id}`, 3],
    ] as const) {
      const note = `Handle with care: ${path}`;
      await app.submit(`/admin/${path}/note`, { note });
      const tab = await check(
        `/admin/${path}/attributes`,
        limit,
        "Priority",
        "High",
        note,
      );
      expectChecked(tab, "optionIds", shared.optionId);
    }
    await check(
      `/admin/attributes/${shared.id}`,
      3,
      `href="/admin/listing/${listing.id}"`,
      "TENT-01 — Tent one",
      `href="/admin/stock/locations/${location.id}"`,
    );
  });
});
