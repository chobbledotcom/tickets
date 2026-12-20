import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { checkboxValues } from "#test/blackbox/record-pages.ts";
import {
  addGroup,
  addImage,
  addListing,
  openShop,
  uploadImage,
} from "#test/blackbox/seed.ts";
import {
  seedHoliday,
  seedNews,
  seedReview,
  seedSitePage,
  seedStockItem,
  seedStockLocation,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestManagerSession } from "#test-utils/session.ts";
import { checkAdminPage } from "./shop.ts";

const linkShop = async () => {
  const { api, app } = await openShop();
  const group = await addGroup(api, "Concerts");
  const page = await seedSitePage(api, "Programme", "programme");
  const news = await seedNews(app, "Summer dates");
  const location = await seedStockLocation(api, "C3", "Cupboard");
  const item = await seedStockItem(api, location, "S1", "Speaker");
  return {
    api,
    check: checkAdminPage(app),
    group,
    news,
    page,
    stock: [`stock_item:${item}`, `stock_location:${location}`],
  };
};

describeWithEnv(
  "image and review choices",
  { db: true, storage: "local", triggers: true },
  () => {
    it("shows the saved group and only the image targets each role can edit", async () => {
      const { api, check, group, news, page, stock } = await linkShop();
      const id = await addImage(api, "Stage", {
        item_id: group,
        item_type: "group",
      });
      const path = `/admin/images/${id}/edit`;
      const checked = [`group:${group}`];
      const owner = await check(
        path,
        3,
        "Programme",
        "Summer dates",
        "Speaker",
      );
      expect(checkboxValues(owner, "imageItems")).toEqual({
        all: [...checked, `page:${page}`, `news:${news}`, ...stock],
        checked,
      });
      const manager = createApp(inProcess, await createTestManagerSession());
      const limited = await checkAdminPage(manager)(
        path,
        3,
        "Concerts",
        "Cupboard",
      );
      expect(checkboxValues(limited, "imageItems")).toEqual({
        all: [...checked, ...stock],
        checked,
      });
    });

    it("orders daily choices around holidays and keeps the review's links without stock", async () => {
      using _clock = new FakeTime("2030-12-24T12:00:00Z");
      const { api, check, group, news, page } = await linkShop();
      const daily = (day: "Wednesday" | "Friday", name: string) =>
        addListing(api, {
          bookable_days: [day],
          listing_type: "daily",
          max_attendees: 10,
          maximum_days_after: 30,
          minimum_days_before: 0,
          name,
        });
      const early = await daily("Wednesday", "Afternoon show");
      const late = await daily("Friday", "Evening show");
      await seedHoliday(api, "Winter break");
      const all = [
        `group:${group}`,
        `page:${page}`,
        `listing:${late.id}`,
        `listing:${early.id}`,
        `news:${news}`,
      ];
      const root = "/admin/site/reviews";
      const fresh = await check(
        `${root}/new`,
        2,
        "Afternoon show",
        "Evening show",
      );
      expect(checkboxValues(fresh, "reviewItems")).toEqual({
        all,
        checked: [],
      });
      const id = await seedReview(api);
      const saved = await api.put(`/api/admin/reviews/${id}`, {
        items: [
          { item_id: page, item_type: "page" },
          { item_id: news, item_type: "news" },
        ],
      });
      expect(saved.status).toBe(200);
      const edit = await check(
        `${root}/${id}/edit`,
        3,
        "Programme",
        "Summer dates",
      );
      expect(checkboxValues(edit, "reviewItems")).toEqual({
        all,
        checked: [`page:${page}`, `news:${news}`],
      });
    });

    it("puts linked images in their saved order before the newest free images", async () => {
      const { api, app } = await openShop();
      const page = await seedSitePage(api, "Gallery", "gallery");
      const item = { item_id: page, item_type: "page" } as const;
      const first = await addImage(api, "First", item);
      const second = await addImage(api, "Second", item);
      const older = await uploadImage(api, "Older");
      const newer = await uploadImage(api, "Newer");
      const html = await checkAdminPage(app)(
        `/admin/site/pages/${page}/images`,
        3,
        "Gallery",
      );
      expect(checkboxValues(html, "imageIds")).toEqual({
        all: [first, second, newer.id, older.id].map(String),
        checked: [first, second].map(String),
      });
    });
  },
);
