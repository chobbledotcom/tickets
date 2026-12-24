import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  addQuestion,
  datedBuyer,
  openDailyFair,
} from "#test/blackbox/bookings/discos.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  addAnswerApi,
  createQuestionApi,
} from "#test/blackbox/questions/support.ts";
import { checkboxValues } from "#test/blackbox/record-pages.ts";
import {
  addGroup,
  addImage,
  addListing,
  createdId,
  openShop,
} from "#test/blackbox/seed.ts";
import { bookRefundedSibling } from "#test-utils/attendees/refunded-sibling.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestEditorSession } from "#test-utils/session.ts";
import { adminReadShop, checkAdminPage } from "./shop.ts";

describeWithEnv(
  "group management tabs",
  { db: true, storage: "local", triggers: true },
  () => {
    it("keeps the group note beside the form, image selection and active sale switch", async () => {
      const { api, app, check, group } = await adminReadShop();
      const root = `/admin/groups/${group}`;
      const note = "Staff enter by the north gate";
      expect((await app.submit(`${root}/note`, { note })).status).toBe(302);
      const id = await addImage(api, "Exhibition hall", {
        item_id: group,
        item_type: "group",
      });
      await check(`${root}/edit`, 3, note, "Day ticket");
      const images = await check(`${root}/images`, 3, note);
      expect(checkboxValues(images, "imageIds").checked).toEqual([String(id)]);
      const actions = await check(
        `${root}/actions`,
        3,
        note,
        `href="${root}/deactivate"`,
      );
      expect(actions).not.toContain(`href="${root}/reactivate"`);
    });

    it("keeps staff notes and sale controls off the editor's tabs", async () => {
      const { app, group } = await adminReadShop();
      const root = `/admin/groups/${group}`;
      const note = "Keep the spare key at reception";
      expect((await app.submit(`${root}/note`, { note })).status).toBe(302);
      const editor = createApp(
        inProcess,
        (await createTestEditorSession()).cookie,
      );
      const check = checkAdminPage(editor);
      const edit = await check(`${root}/edit`, 3, "Day ticket");
      const images = await check(
        `${root}/images`,
        3,
        `action="${root}/images"`,
      );
      const actions = await check(
        `${root}/actions`,
        2,
        `href="${root}/export.json"`,
      );
      for (const html of [edit, images, actions]) {
        expect(html).not.toContain(note);
        expect(html).not.toContain(`href="${root}/deactivate"`);
      }
    });
  },
);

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
      3,
      "Empty group",
    );
    expect(withoutBookings).not.toContain("Dietary needs?");
    const roster = await check(
      `/admin/groups/${empty}/attendees`,
      3,
      "No customers yet",
    );
    expect(roster).not.toContain("<th>Answers</th>");
    const overview = await check(
      `/admin/groups/${group}`,
      3,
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
    const buyer = await createdId(api, "/api/admin/attendees", "attendee", {
      answers: [{ answerId: answers[0]!.id, questionId: id }],
      email: "chris@example.com",
      lines: members.map((listingId) => ({ listingId, quantity: 1 })),
      name: "Chris Visitor",
    });
    const root = `/admin/groups/${group}`;
    await app.submit(`${root}/note`, { note: "Use the side entrance" });
    const overview = await check(
      root,
      3,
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
    const roster = await check(
      `${root}/attendees`,
      3,
      "Use the side entrance",
      "Chris Visitor",
      "Transport?: Coach",
      ...members.map(
        (id) => `action="/admin/listing/${id}/attendee/${buyer}/checkin"`,
      ),
    );
    expect(roster).not.toContain("Night only?");
  });

  it("shows each day's answer but checks in both dates as one booking", async () => {
    const { api, fair, owner, question } = await openDailyFair(
      "Visitor name",
      "listing",
    );
    const group = await addGroup(api, "Fair days");
    const saved = await api.put(`/api/admin/listings/${fair.id}`, {
      group_ids: [group],
    });
    expect(saved.status).toBe(200);
    const buyer = await createdId(
      api,
      "/api/admin/attendees",
      "attendee",
      datedBuyer(question, fair),
    );
    const action = `/admin/listing/${fair.id}/attendee/${buyer}/checkin`;
    const admitted = await owner.submit(action, { quantity: "1" });
    expect(admitted.status).toBe(302);
    const path = `/admin/groups/${group}/attendees`;
    const roster = await checkAdminPage(owner)(
      path,
      3,
      "Dated Buyer",
      `href="${action}?return_url=${encodeURIComponent(path)}"`,
    );
    expect(roster.match(/Visitor name: Day \d/g)).toEqual([
      "Visitor name: Day 1",
      "Visitor name: Day 2",
    ]);
    expect(roster.match(/Check in\/out/g)).toEqual([
      "Check in/out",
      "Check in/out",
    ]);
  });

  it("keeps a single live ticket beside a refunded package line", async () => {
    const { api, app } = await openShop();
    const group = await createdId(api, "/api/admin/groups", "group", {
      is_package: true,
      name: "Weekend pass",
    });
    const member = await addListing(api, {
      group_ids: [group],
      max_attendees: 10,
      max_quantity: 5,
      name: "Workshop",
    });
    const path = `/admin/groups/${group}/attendees`;
    const check = checkAdminPage(app);
    await check(path, 3, "No customers yet");
    const buyer = await bookRefundedSibling(
      member.id,
      group,
      "Sam Visitor",
      "sam@example.com",
    );
    const action = `/admin/listing/${member.id}/attendee/${buyer.id}/checkin`;
    const overrides = [{ price: 1 }, { day_prices: { 2: 1 }, price: null }];
    for (const override of overrides) {
      if (override.day_prices) {
        await addQuestion(app, "Access needs?", "booking", member);
      }
      const saved = await api.put(`/api/admin/groups/${group}`, {
        package_members: [{ listing_id: member.id, ...override }],
      });
      expect(saved.status).toBe(200);
      const roster = await check(
        path,
        3,
        "Sam Visitor",
        "Refunded",
        `action="${action}"`,
      );
      expect(roster).not.toContain(`href="${action}?`);
    }
  });

  it("shows the members, available choices and roster for this group", async () => {
    const { app, check, group } = await adminReadShop();
    expect((await app.get("/admin/groups/999999")).status).toBe(404);
    const root = `/admin/groups/${group}`;
    const overview = await check(
      root,
      3,
      "Exhibition",
      "Day ticket",
      "Night ticket",
    );
    expect(overview).not.toContain("Amy Visitor");
    await check(`${root}/edit`, 3, "Exhibition", "Day ticket");
    const roster = await check(
      `${root}/attendees`,
      3,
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
