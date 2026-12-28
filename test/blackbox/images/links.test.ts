import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { ImageRowSchema } from "#features/images/api-schema.ts";
import {
  ItemLinksAnswerSchema,
  type WireItem,
} from "#shared/admin-api-item-links.ts";
import {
  createSessionApi,
  expectApiError,
  expectJson,
} from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { checkboxValues } from "#test/blackbox/record-pages.ts";
import { addGroup, addListing, uploadImage } from "#test/blackbox/seed.ts";
import {
  followTo,
  openBareApiShop,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import {
  seedNews,
  seedSitePage,
  seedStockItem,
  seedStockLocation,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

const ImageAnswer = v.object({ image: ImageRowSchema });
const box = ({ item_type, item_id }: WireItem) => `${item_type}:${item_id}`;

const imageShop = async () => {
  const { api, app, csrfToken } = await openBareApiShop();
  const toggle = (feature: "site" | "warehouse", on: boolean) =>
    toggleFeature(app, csrfToken, feature, on);
  await toggle("site", true);
  await toggle("warehouse", true);
  const { id } = await uploadImage(api, "Banner");
  const group = await addGroup(api, "Concerts");
  const listing = await addListing(api, { max_attendees: 5, name: "Show" });
  const page = await seedSitePage(api, "Gallery", "gallery");
  const news = await seedNews(app, "Opening night");
  const location = await seedStockLocation(api, "B1", "Shelf");
  const item = await seedStockItem(api, location, "M1", "Microphone");
  return {
    api,
    app,
    csrfToken,
    edit: `/admin/images/${id}/edit`,
    group: { item_id: group, item_type: "group" },
    image: `/api/admin/images/${id}`,
    listing: { item_id: listing.id, item_type: "listing" },
    site: [
      { item_id: news, item_type: "news" },
      { item_id: page, item_type: "page" },
    ],
    stock: [
      { item_id: item, item_type: "stock_item" },
      { item_id: location, item_type: "stock_location" },
    ],
    toggle,
  } as const;
};

describeWithEnv("image link access", { db: true, storage: "local" }, () => {
  it("keeps links that the form hides but lets the API replace them", async () => {
    const { api, app, edit, group, image, listing, site, stock, toggle } =
      await imageShop();
    const expectChoices = async (visible: readonly WireItem[]) => {
      const links = expectJson(
        await api.get("/api/admin/item-links"),
        200,
        ItemLinksAnswerSchema,
      )["item-links"];
      const form = await app.get(edit);
      expect(form.status).toBe(200);
      const expected = [group, listing, ...visible].map(box);
      expect(links.map(({ id, type }) => `${type}:${id}`).toSorted()).toEqual(
        expected,
      );
      expect(checkboxValues(form, "imageItems").all.toSorted()).toEqual(
        expected,
      );
    };
    const linked = [group, ...site, ...stock];
    const initial = await api.put(image, { items: linked });
    expect(expectJson(initial, 200, ImageAnswer).image.items).toEqual(linked);
    await toggle("site", false);
    await expectChoices(stock);
    await toggle("warehouse", false);
    await expectChoices([]);

    const saved = await app.submit(edit, {
      imageItems: box(listing),
      name: "Poster",
    });
    await followTo(app, saved, "/admin/images", "Image updated");
    const retained = [listing, ...site, ...stock];
    expect(
      expectJson(await api.get(image), 200, ImageAnswer).image,
    ).toMatchObject({
      items: retained,
      name: "Poster",
    });
    const omitted = await api.put(image, { name: "Cover" });
    expect(expectJson(omitted, 200, ImageAnswer).image.items).toEqual(retained);
    const replaced = await api.put(image, { items: [group] });
    expect(expectJson(replaced, 200, ImageAnswer).image.items).toEqual([group]);
    await toggle("site", true);
    await expectChoices(site);
    await toggle("warehouse", true);
    await expectChoices([...site, ...stock]);
    expect(
      expectJson(await api.get(image), 200, ImageAnswer).image.items,
    ).toEqual([group]);
  });

  it("refuses hidden targets on both surfaces and reports role errors first", async () => {
    const { api, app, csrfToken, edit, group, image, site, stock, toggle } =
      await imageShop();
    const editor = createSessionApi(
      inProcess,
      (await createTestEditorSession()).cookie,
      csrfToken,
    );
    const manager = createSessionApi(
      inProcess,
      await createTestManagerSession(),
      csrfToken,
    );
    await toggle("site", false);
    await toggle("warehouse", false);
    for (const [feature, targets, client] of [
      ["site", site, editor],
      ["warehouse", stock, manager],
    ] as const) {
      const disabled = `The ${feature} feature is disabled. Turn it on in Settings, then try again.`;
      for (const target of targets) {
        const body = { items: [group, target], name: "Refused" };
        expectApiError(await api.put(image, body), 403, disabled);
        expectApiError(await client.put(image, body), 403, disabled);
        const refused = await app.submit(edit, {
          imageItems: body.items.map(box),
          name: body.name,
        });
        await followTo(app, refused, edit, disabled, "error");
      }
    }
    expectApiError(
      await editor.put(image, { items: [...site, ...stock] }),
      403,
      "Only staff can link an image to a stock item or a location.",
    );
    expectApiError(
      await manager.put(image, { items: [...stock, ...site] }),
      403,
      "Only an owner or editor can link an image to a news post or a page.",
    );
    expect(
      expectJson(await api.get(image), 200, ImageAnswer).image,
    ).toMatchObject({
      items: [],
      name: "Banner",
    });
  });

  it("refuses malformed item link targets on edit without changing links", async () => {
    const { api, app, edit, group, image } = await imageShop();
    await api.put(image, { items: [group] });
    for (const badTarget of ["listing:1:2", "bogus:1"]) {
      const refused = await app.submit(edit, {
        imageItems: badTarget,
        name: "Banner",
      });
      await followTo(app, refused, edit, "Invalid item link target", "error");
    }
    expect(
      expectJson(await api.get(image), 200, ImageAnswer).image.items,
    ).toEqual([group]);
  });
});
