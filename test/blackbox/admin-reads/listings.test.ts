// test-groups: run-alone
// A clock from another test can keep Stock inside the primary read window.
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import {
  addGlowPack,
  datedBuyer,
  FAIR_DATES,
  openDailyFair,
  openDiscos,
} from "#test/blackbox/bookings/discos.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  addAnswerApi,
  createQuestionApi,
} from "#test/blackbox/questions/support.ts";
import {
  checkboxValues,
  expectAbsentAll,
  tableRows,
} from "#test/blackbox/record-pages.ts";
import { createdId, uploadImage } from "#test/blackbox/seed.ts";
import { READ_ONLY_ENV } from "#test/blackbox/settings.ts";
import { LIST, link } from "#test/blackbox/stock/items.ts";
import {
  linkPoolListing,
  POOLS_LIST,
  tentInPool,
} from "#test/blackbox/stock/pools.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { laggingReplica } from "#test-utils/raw-db.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { extractFormEntries } from "#test-utils/test-browser/forms.ts";
import { adminReadShop, checkAdminPage } from "./shop.ts";

const saveNote = async (app: App, root: string, note: string) => {
  const saved = await app.submit(`${root}/note`, { note });
  expect(saved.status).toBe(302);
};

describeWithEnv(
  "listing image reads",
  { db: true, storage: "local", triggers: true },
  () => {
    it("shows the saved image order to an editor without access to notes or staff tabs", async () => {
      const { api, app, check, day } = await adminReadShop();
      const root = `/admin/listing/${day.id}`;
      const path = `${root}/images`;
      const note = "Collect keys at the desk";
      await saveNote(app, root, note);
      const hall = await uploadImage(api, "Exhibition hall");
      const gate = await uploadImage(api, "South gate");
      const imageIds = [String(gate.id), String(hall.id)];
      expect((await app.submit(path, { imageIds })).status).toBe(302);
      const expectImageOrder = (html: string) => {
        const controls = new URLSearchParams(extractFormEntries(html));
        expect(controls.getAll("imageIds")).toEqual(imageIds);
      };
      expectImageOrder(await check(path, 2, note));

      const { cookie } = await createTestEditorSession();
      const editor = createApp(inProcess, cookie);
      const reads: string[] = [];
      using _trace = { [Symbol.dispose]: recordQueries(reads) };
      const images = await checkAdminPage(editor)(
        path,
        2,
        `action="${path}"`,
        "South gate",
        "Exhibition hall",
      );
      expectImageOrder(images);
      expectAbsentAll(images, [note, `href="${root}/note`]);
      for (const tab of ["questions", "attributes", "stock", "activity"]) {
        const url = `${root}/${tab}`;
        expect(images).not.toContain(`href="${url}"`);
        expect((await editor.get(url)).status, url).toBe(404);
      }
      const restricted =
        /\b(?:FROM|JOIN)\s+"?(?:system_notes|questions|listing_questions|attributes|attribute_options|attribute_option_links|stock_\w+|activity_log)\b/i;
      for (const read of reads) expect(read).not.toMatch(restricted);
    });
  },
);

describeWithEnv("listing tab reads", { db: true, triggers: true }, () => {
  it("keeps the listing note on Overview, Edit, Customers, Questions and Attributes", async () => {
    const { app, check, day } = await adminReadShop();
    const root = `/admin/listing/${day.id}`;
    const note = "Use the north gate";
    await saveNote(app, root, note);
    await check(root, 3, "Day ticket", "Exhibition", note);
    await check(
      `${root}/edit`,
      2,
      "Day ticket",
      "Exhibition",
      "Night ticket",
      note,
    );
    await check(`${root}/attendees`, 3, "Day ticket", "Amy Visitor", note);
    await check(`${root}/actions`, 2, note, `/admin/emails?listing=${day.id}`);
    await check(`${root}/questions`, 2, "Day ticket", note);
    await check(`${root}/attributes`, 2, "Day ticket", note);
    await check("/admin/calendar", 3, "Calendar", "Select a date");
    expect((await app.get("/admin/listing/999999/duplicate")).status).toBe(404);
  });

  it("reads the delete and deactivate confirmation pages in three and two calls", async () => {
    const { check, day } = await adminReadShop();
    const root = `/admin/listing/${day.id}`;
    const remove = await check(`${root}/delete`, 3, "Delete: Day ticket");
    expect(remove).toContain("Delete: Day ticket");
    const deactivate = await check(
      `${root}/deactivate`,
      2,
      "Deactivate: Day ticket",
    );
    expect(deactivate).toContain("Deactivate: Day ticket");
  });

  it("opens Edit for an editor and never fetches contacts for a hidden tab or action", async () => {
    const { day } = await adminReadShop();
    const root = `/admin/listing/${day.id}`;
    const { cookie } = await createTestEditorSession();
    const editor = createApp(inProcess, cookie);
    const manager = createApp(inProcess, await createTestManagerSession());
    const reads: string[] = [];
    using _trace = { [Symbol.dispose]: recordQueries(reads) };
    const edit = await checkAdminPage(editor)(root, 2, `action="${root}/edit"`);
    expectAbsentAll(edit, ["Amy Visitor", `href="${root}/attendees"`]);
    expect((await editor.get(`${root}/attendees`)).status).toBe(404);
    for (const staff of [editor, manager]) {
      const page = await checkAdminPage(staff)(
        `${root}/actions`,
        2,
        "Day ticket",
      );
      expect(page).not.toContain("/admin/emails?");
    }
    for (const sql of reads) expect(sql).not.toMatch(/\bpii_blob\b/i);
  });

  it("reads new notes with the stored edit form when the replica lags", async () => {
    const { app, check, day } = await adminReadShop();
    const root = `/admin/listing/${day.id}`;
    const path = `${root}/edit`;
    using clock = new FakeTime();
    clock.tick(60_000);
    using _lag = laggingReplica();
    const note = "Check the south entrance";
    expect(await check(path, 2, "Day ticket")).not.toContain(note);
    await saveNote(app, root, note);
    clock.tick(60_000);
    await check(path, 2, "Day ticket", note);
  });

  it("shows current Stock links and choices beside the note when the replica lags", async () => {
    const { pegs, pool, room, tent } = await tentInPool();
    const { api, app, listing } = room;
    const root = `/admin/listing/${listing.id}`;
    const path = `${root}/stock`;
    const note = "Pack spare pegs";
    await saveNote(app, root, note);

    using clock = new FakeTime();
    clock.tick(60_000);
    using _lag = laggingReplica();
    const choice = `${pegs.sku} — ${pegs.name}`;
    const itemLink = `href="${LIST}/${pegs.id}"`;
    const poolLink = `href="${POOLS_LIST}/${pool.id}"`;
    const check = checkAdminPage(app);
    const before = await check(path, 2, note, choice);
    expectAbsentAll(before, [itemLink, poolLink]);

    await link(api, listing.id, pegs, 3);
    await linkPoolListing(api, pool.id, listing.id);
    clock.tick(60_000);
    const stock = await check(
      path,
      2,
      note,
      itemLink,
      poolLink,
      `${tent.sku} — ${tent.name}`,
    );
    expect(stock).not.toContain(choice);
    const rows = tableRows(stock);
    expect(rows).toContainEqual([
      pegs.sku,
      pegs.name,
      "Available",
      room.bin.path,
      "3",
      "Detach",
    ]);
    expect(rows).toContainEqual([pool.name, "1", "1", "0", "Detach"]);
  });

  it("keeps the listing note and its own Activity entries visible to staff in read-only mode", async () => {
    const { api, app, check, night } = await adminReadShop();
    const root = `/admin/listing/${night.id}`;
    const path = `${root}/activity`;
    const note = "Open the doors at dusk";
    await saveNote(app, root, note);
    const saved = await api.put(`/api/admin/listings/${night.id}`, {
      name: "Evening ticket",
    });
    expect(saved.status).toBe(200);
    const entries = [
      note,
      "Listing 'Night ticket' created",
      "Listing 'Evening ticket' updated",
    ];
    await check(path, 2, ...entries, `href="${root}/qr"`);
    const manager = createApp(inProcess, await createTestManagerSession());
    using _readOnly = withEnv(READ_ONLY_ENV);
    const activity = await checkAdminPage(manager)(path, 2, ...entries);
    expectAbsentAll(activity, [
      "Listing 'Day ticket' created",
      `href="${root}/edit"`,
      `href="${root}/stock"`,
      `href="${root}/qr"`,
    ]);
  });

  it("shows both parents on Edit but no Order QR on the child's Activity tab", async () => {
    const shop = await openDiscos();
    const child = await addGlowPack(shop, [shop.discoA, shop.discoB]);
    const check = checkAdminPage(shop.owner);
    const parent = await check(
      `/admin/listing/${shop.discoA.id}/edit`,
      2,
      "Glow Pack",
    );
    expect(checkboxValues(parent, "childListingIds").checked).toEqual([
      String(child.id),
    ]);
    await check(
      `/admin/listing/${child.id}/edit`,
      2,
      "This listing is itself offered under: Disco A, Disco B.",
    );
    const root = `/admin/listing/${child.id}`;
    const activity = await check(
      `${root}/activity`,
      2,
      "Listing 'Glow Pack' created",
    );
    expect(activity).not.toContain(`href="${root}/qr"`);
  });

  it("shows notes and choice totals without the buyer's private answers", async () => {
    const { api, app, check, day, night } = await adminReadShop();
    const meal = await createQuestionApi(api, {
      assign_all: true,
      display_type: "radio",
      text: "Lunch?",
    });
    const { answers } = await addAnswerApi(api, meal.id, "Sandwich");
    const access = await createQuestionApi(api, {
      assign_all: true,
      display_type: "free_text",
      text: "Access needs?",
    });
    const buyer = await createdId(api, "/api/admin/attendees", "attendee", {
      answers: [
        { answerId: answers[0]!.id, questionId: meal.id },
        { freeText: "Private access details", questionId: access.id },
      ],
      email: "alex@example.com",
      lines: [{ listingId: day.id, quantity: 1 }],
      name: "Alex Guest",
    });
    for (const note of ["Meet at the gate", "Bring a map"]) {
      await saveNote(app, `/admin/attendee/${buyer}`, note);
    }
    const overview = await check(
      `/admin/listing/${day.id}`,
      3,
      "Sandwich (1)",
      "Access needs?",
      "Alex Guest",
      "Meet at the gate",
      "Bring a map",
    );
    expect(overview).not.toContain("Private access details");
    const other = await check(`/admin/listing/${night.id}`, 3, "Sandwich (0)");
    expect(other).not.toContain("Meet at the gate");
    expect(other).not.toContain("Alex Guest");
  });

  it("shows only the selected day's answers but counts both days at check-in", async () => {
    const { api, fair, owner, question } = await openDailyFair(
      "Name",
      "listing",
    );
    const path = `/admin/listing/${fair.id}/attendees`;
    const check = checkAdminPage(owner);
    await check(path, 2, "Daily Fair");
    const response = await api.post(
      "/api/admin/attendees",
      datedBuyer(question, fair),
    );
    expect(response.status).toBe(201);
    await check(path, 3, "Dated Buyer", "Day 1", "Day 2");
    const first = await check(
      `${path}?date=${FAIR_DATES[0]}`,
      3,
      "Dated Buyer",
      "Day 1",
    );
    expect(first).toMatch(
      /href="\/admin\/listing\/\d+\/attendee\/\d+\/checkin/,
    );
    expect(first).not.toContain("Day 2");
    const empty = await check(`${path}?date=2027-01-03`, 2, "Daily Fair");
    expect(empty).not.toContain("Dated Buyer");
  });

  it("skips attendee lookups on an empty roster", async () => {
    const { check, night } = await adminReadShop();
    const root = `/admin/listing/${night.id}`;
    await check(root, 3, "Night ticket");
    const actions = await check(`${root}/actions`, 2, "Night ticket");
    expect(actions).not.toContain("/admin/emails?");
    const html = await check(`${root}/attendees`, 2, "Night ticket");
    expect(html).not.toContain("Amy Visitor");
  });
});
