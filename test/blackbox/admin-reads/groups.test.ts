import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createQuestionApi } from "#test/blackbox/questions/support.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop } from "./shop.ts";

describeWithEnv("group page reads", { db: true, triggers: true }, () => {
  it("shows a free-text question without a call for choice totals", async () => {
    const { api, check, group } = await adminReadShop();
    await createQuestionApi(api, {
      assign_all: true,
      display_type: "free_text",
      text: "Dietary needs?",
    });
    const overview = await check(
      `/admin/groups/${group}`,
      6,
      "<th>Dietary needs?</th>",
      "Day ticket",
    );
    expect(overview).not.toContain("Amy Visitor");
  });

  it("shows the members, available choices and roster for this group", async () => {
    const { check, group } = await adminReadShop();
    const root = `/admin/groups/${group}`;
    const overview = await check(
      root,
      6,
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
