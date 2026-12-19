import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  errorOn,
  expectAbsentAll,
  expectBoxes,
  expectRefusedForm,
  recordFacts,
  recordPanel,
} from "#test/blackbox/record-pages.ts";
import {
  boxText,
  followed,
  followTo,
  READ_ONLY_ENV,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  changeItem,
  itemBody,
  LIST,
  moveItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

const invalid = "Enter a name and a last day of today or later.";
const stale = "The item or hold changed. Open the item again.";
const fields = { heldFor: "Alex & Pat", lastDay: "2099-01-01" };

const batchPage = async () => {
  const room = await stockRoom();
  const item = await addBulkItem(room);
  const path = `${LIST}/${item.id}`;
  const action = `${path}/holds`;
  return { ...room, action, item, path, release: `${action}/release` };
};

describeWithEnv("warehouse hold forms", { db: true }, () => {
  it("hides hold actions and refuses old forms when Warehouse is off", async () => {
    const { app, action, path, release } = await batchPage();
    const page = await app.get(path);
    const held = await followed(
      app,
      await app.submitPage(page, action, fields),
    );
    await followed(app, await app.submitPage(held, release));
    await toggleFeature(
      app,
      boxText(page.html, "csrfToken"),
      "warehouse",
      false,
    );
    expectAbsentAll((await app.get(path)).html, [
      "Place hold",
      "Release hold",
      "Alex",
    ]);
    expect((await app.get(LIST)).html).not.toContain("View reserved stock");
    expect((await app.submitPage(page, action, fields)).status).toBe(404);
    expect((await app.submitPage(held, release)).status).toBe(404);
  });

  it("keeps the name and date after refusals and shows the new batch size before a retry", async () => {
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
      { quantity: "2" },
      { revision: "1e0" },
      { idempotencyKey: null },
    ]) {
      const refused = await app.submitPage(correction, action, {
        ...fields,
        ...bad,
      });
      expect([refused.status, errorOn(refused)]).toEqual([400, invalid]);
    }
    await changeItem(api, item.id, { quantity: 15, revision: item.revision });
    const changed = await app.submitPage(correction, action, {
      lastDay: fields.lastDay,
    });
    expect([changed.status, errorOn(changed)]).toEqual([409, stale]);
    expectBoxes(changed.html, fields);
    expect(recordPanel(changed, "Holds").textContent).toContain("15");
    const held = await followed(app, await app.submitPage(changed, action));
    expect(recordFacts(held)).toMatchObject({
      "On hand": "15",
      Status: "Reserved",
    });
    expectIncludesAll(pageText(recordPanel(held, "Holds")), [
      fields.heldFor,
      "15",
      "19 December 2026",
      "1 January 2099",
    ]);
  });

  it("lets a manager place and release a hold and reports the current result on repeat submits", async () => {
    const { app, action, path, release } = await batchPage();
    const staff = createApp(inProcess, await createTestManagerSession());
    const page = await staff.get(path);
    const submit = () => staff.submitPage(page, action, fields);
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
    for (const denied of [
      await editor.get(path),
      await editor.submitPage(page, action, fields),
      await editor.submitPage(saved, release),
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
    );
    expect(await replay()).toContain(`Someone already released hold ${id}.`);
  });

  it("shows a hold through its last day and does not recreate it after midnight", async () => {
    using clock = new FakeTime("2026-12-19T23:59:59.999Z");
    const { app, action, path } = await batchPage();
    const page = await app.get(path);
    expect(boxText(page.html, "lastDay")).toBe("2026-12-19");
    const send = () => app.submitPage(page, action, { heldFor: "Ada" });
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
    expect((await app.get(`${LIST}/${empty.id}`)).html).not.toContain(
      "Place hold",
    );
    const unit = await addItem(api, itemBody({ bin }));
    const form = await app.get(path);
    await placeHold(api, item, "Another group");
    const conflict = await app.submitPage(form, action, fields);
    expect(conflict.status).toBe(409);
    expect(conflict.html).toContain("Another group");
    expect(conflict.html).not.toContain("Place hold");
    await moveItem(api, item.id, "report_damaged", item.revision);
    const damaged = await app.get(path);
    expect(recordFacts(damaged).Status).toBe("Damaged");
    expect(damaged.html).toContain(`action="${release}"`);
    expect((await app.get(`${LIST}?status=reserved`)).html).toContain(item.sku);
    using _readOnly = withEnv(READ_ONLY_ENV);
    const read = await app.get(path);
    expect(read.html).toContain("Another group");
    expect(read.html).not.toContain("Release hold");
    expect((await app.get(`${LIST}/${unit.id}`)).html).not.toContain(
      "Place hold",
    );
  });
});
