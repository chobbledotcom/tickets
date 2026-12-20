import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  type App,
  createApp,
  inProcess,
  type Page,
} from "#test/blackbox/driver.ts";
import {
  errorOn,
  expectAbsentAll,
  expectBoxes,
  expectRefusedApiWrites,
  expectRefusedForm,
  recordFacts,
  recordPanel,
} from "#test/blackbox/record-pages.ts";
import {
  boxText,
  followed,
  followTo,
  formToken,
  READ_ONLY_ENV,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import { HOLD_API, holdBody, placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  changeItem,
  itemBody,
  LIST,
  moveItem,
  PATH,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

const invalid =
  "Enter a name and a whole quantity from 1 to 1,000,000. Choose today or a later date for the last day.";
const stale = "The item or hold changed. Open the item again.";
const fields = { heldFor: "Alex & Pat", lastDay: "2099-01-01", quantity: "2" };
const longestName = "A".repeat(MAX_INPUT_LENGTH);

const batchPage = async (details: Record<string, unknown> = {}) => {
  const room = await stockRoom();
  const item = await addBulkItem(room, details);
  const path = `${LIST}/${item.id}`;
  const action = `${path}/holds`;
  return { ...room, action, item, path, release: `${action}/release` };
};

const confirm = async (app: App, review: Page, action: string) =>
  followed(app, await app.submitPage(review, action));

describeWithEnv("warehouse hold forms", { db: true }, () => {
  it("reviews the free quantity before and after a hold without changing stock", async () => {
    using _clock = new FakeTime("2026-12-19T12:00:00Z");
    const { app, api, action, item, path } = await batchPage({ quantity: 5 });
    const page = await app.get(path);
    expect(boxText(page.html, "quantity")).toBe("1");
    expect(page.html).not.toContain("Place hold");
    const review = await app.submitPage(page, action, fields);
    expect(review.status).toBe(200);
    const summary = recordPanel(review, "Review hold");
    expectIncludesAll(pageText(summary), [
      "Held for Alex & Pat",
      "Quantity 2",
      "Last day Thursday 1 January 2099",
      "Lowest free quantity before 5",
      "Lowest free quantity after 3",
      "First day with the least free stock Saturday 19 December 2026",
      "Place hold",
      "Cancel",
    ]);
    expect(await api.get(`${PATH}/${item.id}/holds`)).toEqual({
      body: { holds: [] },
      status: 200,
    });
    const held = await confirm(app, review, action);
    const next = await app.submitPage(held, action, { heldFor: "Ben" });
    expectIncludesAll(pageText(recordPanel(next, "Review hold")), [
      "Lowest free quantity before 3",
      "Lowest free quantity after 2",
    ]);
    const both = await confirm(app, next, action);
    expect(recordFacts(both)).toMatchObject({
      "On hand": "5",
      Status: "Reserved",
    });
    expectIncludesAll(pageText(recordPanel(both, "Holds")), [
      "Held 3 Free 2",
      "First day with the least free stock Saturday 19 December 2026",
      "Held for Alex & Pat Quantity 2",
      "Held for Ben Quantity 1",
    ]);
  });

  it("refuses both review and confirmation after staff delete the item", async () => {
    const { app, api, action, item, path } = await batchPage();
    const page = await app.get(path);
    const review = await app.submitPage(page, action, fields);
    await moveItem(api, item.id, "retire", item.revision);
    const removed = await api.del(`${PATH}/${item.id}`, {
      confirm_identifier: item.name,
    });
    expect(removed.status).toBe(200);
    expect((await app.submitPage(page, action, fields)).status).toBe(404);
    expect((await app.submitPage(review, action)).status).toBe(404);
  });

  it("reports the first short day if another hold takes stock after review", async () => {
    using _clock = new FakeTime("2026-12-19T12:00:00Z");
    const { app, api, action, item, path } = await batchPage({ quantity: 5 });
    const review = await app.submit(path, fields, action);
    await placeHold(api, item, "Ada", fields.lastDay, 4);
    const changed = await app.submitPage(review, action);
    expect([changed.status, errorOn(changed)]).toEqual([
      409,
      "Free on Saturday 19 December 2026: 1. Check the quantity, holds and booking reservations.",
    ]);
    expectBoxes(changed.html, fields);
    expect(pageText(recordPanel(changed, "Holds"))).toContain("Held 4 Free 1");
    expect(changed.html).not.toContain("Place hold");
  });

  it("hides hold actions and refuses old forms when Warehouse is off", async () => {
    const { app, action, path, release } = await batchPage();
    const page = await app.get(path);
    const review = await app.submitPage(page, action, fields);
    const held = await confirm(app, review, action);
    await followed(app, await app.submitPage(held, release));
    await toggleFeature(
      app,
      boxText(page.html, "csrfToken"),
      "warehouse",
      false,
    );
    expectAbsentAll((await app.get(path)).html, [
      "Review hold",
      "Place hold",
      "Release hold",
      "Alex",
    ]);
    expect((await app.get(LIST)).html).not.toContain("View reserved stock");
    expect((await app.submitPage(page, action, fields)).status).toBe(404);
    expect((await app.submitPage(review, action)).status).toBe(404);
    expect((await app.submitPage(held, release)).status).toBe(404);
  });

  it("names each missing hold field and accepts a trimmed name at the limit", async () => {
    const { api, item } = await batchPage();
    const body = holdBody(item);
    const itemError = "stock_item_id must be a positive whole number";
    const revisionError = "revision must be a positive whole number";
    await expectRefusedApiWrites(api, "POST", HOLD_API, [
      [{ ...body, stock_item_id: undefined }, itemError],
      [{ ...body, revision: undefined }, revisionError],
      [{ ...body, held_for: undefined }, "held_for is required"],
      [{ ...body, last_day: undefined }, "last_day is required"],
      [{ ...body, idempotency_key: undefined }, "idempotency_key must be text"],
      [{ ...body, last_day: "2099-02-29" }, "last_day has an invalid value"],
      [
        { ...body, last_day: "9999-12-31" },
        "last_day must be 9999-12-30 or earlier",
      ],
      [
        { ...body, held_for: `${longestName}B` },
        `held_for must be ${MAX_INPUT_LENGTH} characters or fewer`,
      ],
    ]);
    const hold = await placeHold(api, item, ` ${longestName} `);
    expect(hold.held_for).toBe(longestName);
    await expectRefusedApiWrites(
      api,
      "POST",
      `${HOLD_API}/${hold.id}/release`,
      [
        [{ revision: hold.revision }, itemError],
        [{ stock_item_id: item.id }, revisionError],
      ],
    );
  });

  it("shows the Held for limit and lets the operator shorten a refused name", async () => {
    const { app, path, action } = await batchPage();
    const page = await expectRefusedForm(
      app,
      path,
      { ...fields, heldFor: `${longestName}B` },
      `Held for must be ${MAX_INPUT_LENGTH} characters or fewer`,
      { action },
    );
    const box = pageRegion(page, 'input[name="heldFor"]', "Held for");
    expect(box.getAttribute("maxlength")).toBe(String(MAX_INPUT_LENGTH));
    const review = await app.submitPage(page, action, { heldFor: longestName });
    const held = await confirm(app, review, action);
    expect(pageText(recordPanel(held, "Holds"))).toContain(longestName);
  });

  it("keeps the answers after refusals and shows the new batch size before a retry", async () => {
    using _clock = new FakeTime("2026-12-19T12:00:00Z");
    const { app, api, action, item, path } = await batchPage();
    const correction = await expectRefusedForm(
      app,
      path,
      { ...fields, lastDay: "2000-01-01" },
      invalid,
      { action },
    );
    for (const bad of [
      { heldFor: "   " },
      { heldFor: ["Ada", "Pat"] },
      { lastDay: "2099-02-29" },
      { lastDay: "9999-12-31" },
      { quantity: null },
      { quantity: "0" },
      { quantity: "1.2" },
      { quantity: "1e2" },
      { quantity: "1000001" },
      { quantity: ["1", "2"] },
      { intent: null },
      { intent: "unknown" },
      { revision: "1e0" },
      { idempotencyKey: null },
    ]) {
      const refused = await app.submitPage(correction, action, {
        ...fields,
        ...bad,
      });
      expect([refused.status, errorOn(refused)]).toEqual([422, invalid]);
    }
    const review = await app.submitPage(correction, action, fields);
    const malformed = await app.submitPage(review, action, { quantity: null });
    expect([malformed.status, errorOn(malformed)]).toEqual([422, invalid]);
    await changeItem(api, item.id, { quantity: 15, revision: item.revision });
    const rejected = await app.submitPage(review, action);
    expect([rejected.status, errorOn(rejected)]).toEqual([409, stale]);
    const changed = await app.submitPage(correction, action, fields);
    expect([changed.status, errorOn(changed)]).toEqual([409, stale]);
    expectBoxes(changed.html, fields);
    expect(pageText(recordPanel(changed, "Holds"))).toContain("Free 15");
    const retry = await app.submitPage(changed, action);
    const held = await confirm(app, retry, action);
    expect(recordFacts(held)).toMatchObject({
      "On hand": "15",
      Status: "Reserved",
    });
    expectIncludesAll(pageText(recordPanel(held, "Holds")), [
      fields.heldFor,
      "Held 2 Free 13",
      "19 December 2026",
      "1 January 2099",
    ]);
  });

  it("lets a manager place and release a hold and reports the current result on repeat submits", async () => {
    const { app, action, path, release } = await batchPage();
    const staff = createApp(inProcess, await createTestManagerSession());
    const page = await staff.get(path);
    const review = await staff.submitPage(page, action, fields);
    const submit = () => staff.submitPage(review, action);
    const saved = await followed(staff, await submit());
    const id = boxText(saved.html, "holdId");
    expect(saved.html).toContain(`Hold ${id} placed.`);
    expectAbsentAll(saved.html, [
      "Place hold",
      "Check out",
      "Send to another place",
      'value="retire"',
    ]);
    const replay = async () => (await followed(staff, await submit())).html;
    expect(await replay()).toContain(`You already placed hold ${id}.`);
    const editor = createApp(
      inProcess,
      (await createTestEditorSession()).cookie,
    );
    const csrfToken = await formToken(editor, "/admin/logout");
    for (const denied of [
      await editor.get(path),
      await editor.submitPage(page, action, { ...fields, csrfToken }),
      await editor.submitPage(review, action, { csrfToken }),
      await editor.submitPage(saved, release, { csrfToken }),
    ]) {
      expect(denied.status).toBe(403);
      expect(denied.html).not.toContain("Alex");
    }
    const owner = await app.get(path);
    expect(owner.html).toContain("Alex &amp; Pat");
    await followTo(
      staff,
      await staff.submitPage(saved, release, { holdId: "0" }),
      path,
      stale,
      "error",
      400,
    );
    await followTo(
      staff,
      await staff.submitPage(saved, release, { holdId: "999999" }),
      path,
      "This hold no longer exists. Open the item again.",
      "error",
      404,
    );
    const released = await followTo(
      staff,
      await staff.submitPage(saved, release),
      path,
      `Hold ${id} released.`,
    );
    expect(recordFacts(released).Status).toBe("Available");
    expectAbsentAll(released.html, ["Alex", "Release hold"]);
    await followTo(
      staff,
      await staff.submitPage(saved, release),
      path,
      stale,
      "error",
      409,
    );
    expect(await replay()).toContain(`Someone already released hold ${id}.`);
  });

  it("shows a hold through its last day and does not recreate it after midnight", async () => {
    using clock = new FakeTime("2026-12-19T23:59:59.999Z");
    const { app, action, path } = await batchPage();
    const page = await app.get(path);
    expect(boxText(page.html, "lastDay")).toBe("2026-12-19");
    const review = await app.submitPage(page, action, { heldFor: "Ada" });
    const send = () => app.submitPage(review, action);
    const saved = await followed(app, await send());
    const id = boxText(saved.html, "holdId");
    expect(saved.html).toContain("Saturday 19 December 2026");
    clock.tick(1);
    const expired = await followed(app, await send());
    expect(expired.html).toContain(`Hold ${id} already ended.`);
    expect(recordFacts(expired).Status).toBe("Available");
    expect(boxText(expired.html, "lastDay")).toBe("2026-12-20");
    expectAbsentAll(expired.html, ["Ada", "Release hold"]);
  });

  it("offers release even after damage but no writes in read-only mode", async () => {
    const { app, api, action, item, path, release, bin } = await batchPage();
    const empty = await addBulkItem(
      { api, bin },
      { quantity: 0, sku: "EMPTY" },
    );
    const emptyPage = await app.get(`${LIST}/${empty.id}`);
    expect(recordFacts(emptyPage)).toMatchObject({
      "On hand": "0",
      SKU: empty.sku,
    });
    expect(emptyPage.html).not.toContain("Review hold");
    const unit = await addItem(api, itemBody({ bin }));
    const unitPath = `${LIST}/${unit.id}`;
    const unitForm = await app.get(unitPath);
    const quantity = pageRegion(unitForm, 'input[name="quantity"]', "Quantity");
    expect([
      quantity.getAttribute("type"),
      quantity.getAttribute("value"),
    ]).toEqual(["hidden", "1"]);
    const badUnit = await app.submitPage(unitForm, `${unitPath}/holds`, fields);
    expect(badUnit.status).toBe(409);
    expect(errorOn(badUnit)).toContain(": 1. Check the quantity");
    const form = await app.get(path);
    await placeHold(api, item, "Another group", fields.lastDay, 11);
    const conflict = await app.submitPage(form, action, fields);
    expect(conflict.status).toBe(409);
    expect(conflict.html).toContain("Another group");
    expectBoxes(conflict.html, fields);
    await moveItem(api, item.id, "report_damaged", item.revision);
    const damaged = await app.get(path);
    expect(recordFacts(damaged)).toMatchObject({
      "On hand": "12",
      Status: "Damaged",
    });
    expect(pageText(recordPanel(damaged, "Holds"))).toContain("Held 11 Free 0");
    expect(damaged.html).not.toContain("Review hold");
    expect(damaged.html).toContain(`action="${release}"`);
    expect((await app.get(`${LIST}?status=reserved`)).html).toContain(item.sku);
    using _readOnly = withEnv(READ_ONLY_ENV);
    const read = await app.get(path);
    expect(read.html).toContain("Another group");
    expect(read.html).not.toContain("Release hold");
    const unitPage = await app.get(unitPath);
    expect(recordFacts(unitPage)).toMatchObject({
      SKU: unit.sku,
      Status: "Available",
    });
    expect(unitPage.html).not.toContain("Review hold");
  });
});
