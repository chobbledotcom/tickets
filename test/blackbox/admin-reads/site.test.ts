import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { seedCategory } from "#test/blackbox/shop-subjects.ts";
import {
  ADMIN_SITE_PAGES,
  addSitePageApi,
} from "#test/blackbox/site/pages-support.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminReadShop } from "./shop.ts";

describeWithEnv("site management reads", { db: true, triggers: true }, () => {
  it("updates the page list and offers both listings and groups", async () => {
    const { api, check } = await adminReadShop();
    await check(ADMIN_SITE_PAGES, 2, "No pages yet.");
    const page = await addSitePageApi(api, {
      name: "Summer events",
      slug: "summer-events",
    });
    const list = await check(ADMIN_SITE_PAGES, 2, "Summer events");
    expect(list).not.toContain("No pages yet.");
    await check(
      `${ADMIN_SITE_PAGES}/${page.id}/items`,
      4,
      "Summer events",
      "Day ticket",
      "Exhibition",
    );
    await seedCategory(api, "Seasonal tickets");
    await check("/admin/categories", 2, "Seasonal tickets");
  });
});
