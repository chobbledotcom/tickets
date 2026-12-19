import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop } from "./shop.ts";

describeWithEnv("group page reads", { db: true, triggers: true }, () => {
  it("shows the members, available choices and roster for this group", async () => {
    const { check, group } = await adminReadShop();
    const root = `/admin/groups/${group}`;
    const overview = await check(
      root,
      7,
      "Exhibition",
      "Day ticket",
      "Night ticket",
    );
    expect(overview).not.toContain("Amy Visitor");
    await check(`${root}/edit`, 7, "Exhibition", "Day ticket");
    const roster = await check(
      `${root}/attendees`,
      8,
      "Exhibition",
      "Amy Visitor",
    );
    expect(roster).not.toContain("Night ticket");
    await check(
      "/admin/scanner",
      3,
      "Day ticket",
      "Night ticket",
      "Exhibition",
    );
  });
});
