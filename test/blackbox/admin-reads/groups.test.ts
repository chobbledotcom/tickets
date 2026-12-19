import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addQuestion } from "#test/blackbox/bookings/discos.ts";
import {
  addAnswerApi,
  createQuestionApi,
} from "#test/blackbox/questions/support.ts";
import { addGroup, addListing, createdId } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop } from "./shop.ts";

describeWithEnv("group page reads", { db: true, triggers: true }, () => {
  it("shows a free-text question without a call for choice totals", async () => {
    const { api, check, group } = await adminReadShop();
    const empty = await addGroup(api, "Empty group");
    await createQuestionApi(api, {
      assign_all: true,
      display_type: "free_text",
      text: "Dietary needs?",
    });
    const withoutBookings = await check(
      `/admin/groups/${empty}`,
      4,
      "Empty group",
    );
    expect(withoutBookings).not.toContain("Dietary needs?");
    const overview = await check(
      `/admin/groups/${group}`,
      4,
      "<th>Dietary needs?</th>",
      "Day ticket",
    );
    expect(overview).not.toContain("Amy Visitor");
  });

  it("shows group notes and counts a choice once across two member listings", async () => {
    const { api, app, check, day, group, night } = await adminReadShop();
    const second = await addListing(api, {
      group_ids: [group],
      max_attendees: 10,
      name: "Afternoon ticket",
    });
    const members = [day.id, second.id];
    const { id } = await createQuestionApi(api, {
      display_type: "radio",
      text: "Transport?",
    });
    const { answers } = await addAnswerApi(api, id, "Coach");
    const path = `/admin/questions/${id}`;
    await app.submit(
      path,
      { listingIds: members.map(String) },
      `${path}/listings`,
    );
    await addQuestion(app, "Night only?", "booking", night);
    await createdId(api, "/api/admin/attendees", "attendee", {
      answers: [{ answerId: answers[0]!.id, questionId: id }],
      email: "chris@example.com",
      lines: members.map((listingId) => ({ listingId, quantity: 1 })),
      name: "Chris Visitor",
    });
    const root = `/admin/groups/${group}`;
    await app.submit(`${root}/note`, { note: "Use the side entrance" });
    const overview = await check(
      root,
      4,
      "Use the side entrance",
      "<th>Transport?</th>",
      "Coach (1)",
      "Afternoon ticket",
    );
    expect(overview).not.toContain("Night only?");
    expect(overview).not.toContain("Chris Visitor");
    expect(overview.match(/<th>Transport\?<\/th>/g)).toEqual([
      "<th>Transport?</th>",
    ]);
  });

  it("shows the members, available choices and roster for this group", async () => {
    const { app, check, group } = await adminReadShop();
    expect((await app.get("/admin/groups/999999")).status).toBe(404);
    const root = `/admin/groups/${group}`;
    const overview = await check(
      root,
      4,
      "Exhibition",
      "Day ticket",
      "Night ticket",
    );
    expect(overview).not.toContain("Amy Visitor");
    await check(`${root}/edit`, 6, "Exhibition", "Day ticket");
    const roster = await check(
      `${root}/attendees`,
      7,
      "Exhibition",
      "Amy Visitor",
    );
    expect(roster).not.toContain("Night ticket");
    await check(
      "/admin/scanner",
      2,
      "Day ticket",
      "Night ticket",
      "Exhibition",
    );
  });
});
