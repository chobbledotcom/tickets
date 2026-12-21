import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  addGlowPack,
  datedBuyer,
  FAIR_DATES,
  openDailyFair,
  openDiscos,
} from "#test/blackbox/bookings/discos.ts";
import {
  addAnswerApi,
  createQuestionApi,
} from "#test/blackbox/questions/support.ts";
import { checkboxValues } from "#test/blackbox/record-pages.ts";
import { createdId } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop, checkAdminPage } from "./shop.ts";

describeWithEnv("listing tab reads", { db: true, triggers: true }, () => {
  it("shows the listing and its group on the overview, edit form and roster", async () => {
    const { app, check, day } = await adminReadShop();
    const root = `/admin/listing/${day.id}`;
    const note = "Use the north gate";
    expect((await app.submit(`${root}/note`, { note })).status).toBe(302);
    await check(root, 4, "Day ticket", "Exhibition", note);
    await check(
      `${root}/edit`,
      3,
      "Day ticket",
      "Exhibition",
      "Night ticket",
      note,
    );
    await check(`${root}/attendees`, 4, "Day ticket", "Amy Visitor", note);
    await check(`${root}/questions`, 3, "Day ticket");
    await check(`${root}/attributes`, 3, "Day ticket");
    await check("/admin/calendar", 4, "Calendar", "Select a date");
    expect((await app.get("/admin/listing/999999/duplicate")).status).toBe(404);
  });

  it("shows the selected child and both listings that offer it", async () => {
    const shop = await openDiscos();
    const child = await addGlowPack(shop, [shop.discoA, shop.discoB]);
    const check = checkAdminPage(shop.owner);
    const parent = await check(
      `/admin/listing/${shop.discoA.id}/edit`,
      3,
      "Glow Pack",
    );
    expect(checkboxValues(parent, "childListingIds").checked).toEqual([
      String(child.id),
    ]);
    await check(
      `/admin/listing/${child.id}/edit`,
      3,
      "This listing is itself offered under: Disco A, Disco B.",
    );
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
      const saved = await app.submit(`/admin/attendee/${buyer}/note`, { note });
      expect(saved.status).toBe(302);
    }
    const overview = await check(
      `/admin/listing/${day.id}`,
      4,
      "Sandwich (1)",
      "Access needs?",
      "Alex Guest",
      "Meet at the gate",
      "Bring a map",
    );
    expect(overview).not.toContain("Private access details");
    const other = await check(`/admin/listing/${night.id}`, 4, "Sandwich (0)");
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
    await check(path, 3, "Daily Fair");
    const response = await api.post(
      "/api/admin/attendees",
      datedBuyer(question, fair),
    );
    expect(response.status).toBe(201);
    await check(path, 4, "Dated Buyer", "Day 1", "Day 2");
    const first = await check(
      `${path}?date=${FAIR_DATES[0]}`,
      4,
      "Dated Buyer",
      "Day 1",
    );
    expect(first).toMatch(
      /href="\/admin\/listing\/\d+\/attendee\/\d+\/checkin/,
    );
    expect(first).not.toContain("Day 2");
    const empty = await check(`${path}?date=2027-01-03`, 3, "Daily Fair");
    expect(empty).not.toContain("Dated Buyer");
  });

  it("skips attendee lookups on an empty roster", async () => {
    const { check, night } = await adminReadShop();
    const root = `/admin/listing/${night.id}`;
    await check(root, 4, "Night ticket");
    const html = await check(`${root}/attendees`, 3, "Night ticket");
    expect(html).not.toContain("Amy Visitor");
  });
});
