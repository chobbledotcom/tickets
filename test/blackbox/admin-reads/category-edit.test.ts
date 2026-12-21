import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { CATEGORIES } from "#test/blackbox/categories/support.ts";
import { checkboxValues, selectedValue } from "#test/blackbox/record-pages.ts";
import { createdId } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop } from "./shop.ts";

describeWithEnv("category page reads", { db: true, triggers: true }, () => {
  it("keeps the parent and linked choices separate from the other options", async () => {
    const { api, app, check, day, group, night } = await adminReadShop();
    const add = (fields: Record<string, unknown>) =>
      createdId(api, "/api/admin/categories", "category", fields);
    const parent = await add({ name: "Visits" });
    const id = await add({
      group_ids: [group],
      listing_ids: [night.id],
      name: "After dark",
      parent_category_id: parent,
    });
    await add({ name: "Late entry", parent_category_id: id });
    const root = `${CATEGORIES}/${id}`;
    const edit = `${root}/edit`;
    const html = await check(
      edit,
      3,
      "Visits",
      "After dark",
      "Day ticket",
      "Night ticket",
      "Exhibition",
    );
    expect(html).not.toContain("Late entry");
    const form = { html };
    expect(selectedValue(form, "parentCategoryId")).toBe(String(parent));
    const choices = (page: { html: string }) => ({
      groups: checkboxValues(page, "groupIds").checked,
      listings: checkboxValues(page, "listingIds").checked,
    });
    expect(choices(form)).toEqual({
      groups: [String(group)],
      listings: [String(night.id)],
    });

    const refused = await app.submit(edit, {
      groupIds: null,
      listingIds: String(day.id),
      parentCategoryId: String(id),
    });
    expect(refused.status).toBe(400);
    expect(choices(refused)).toEqual({
      groups: [],
      listings: [String(day.id)],
    });
    const overview = await check(
      root,
      4,
      "Visits",
      "Late entry",
      "Night ticket",
      "Exhibition",
    );
    expect(overview).not.toContain("Day ticket");
    const listing = await check(
      `/admin/listing/${night.id}/edit`,
      3,
      "After dark",
    );
    expect(checkboxValues(listing, "categoryIds").checked).toEqual([
      String(id),
    ]);
  });
});
