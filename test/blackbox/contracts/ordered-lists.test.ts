/**
 * Every ordered admin list in `ORDERED_LISTS` shares the same reorder contract:
 * boundary arrows (no up on first, no down on last), `move-after`,
 * `move-before`, refusal of self/stale/foreign-parent anchors without changing
 * order, and 404 on a missing row. Keyed by `ORDERED_LISTS` so any new list
 * fails compilation until covered here.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { ORDERED_LISTS } from "#shared/ordered-lists/lists.ts";
import type { Page } from "#test/blackbox/driver.ts";
import {
  addGroup,
  addListing,
  openShop,
  type Shop,
  uploadImage,
} from "#test/blackbox/seed.ts";
import { followTo, formToken } from "#test/blackbox/settings.ts";
import {
  seedAnswer,
  seedAttribute,
  seedAttributeOption,
  seedCategory,
  seedNews,
  seedQuestion,
  seedSitePage,
  seedStatus,
  seedStockItem,
  seedStockLocation,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

const STALE_MESSAGE =
  "That list changed since you opened it. Please try the move again.";

type OrderedListKey = keyof typeof ORDERED_LISTS;

/** One seeded ordered list with three rows to exercise every move rule. */
interface OrderedSubject {
  anchors: readonly [string, string, string];
  foreignAnchor?: string | undefined;
  listPath: string;
  missingRowPath: string;
  moved: string;
  rowPath: (anchor: string) => string;
}

/** Read the anchor values inside the `[data-sortable]` container that holds `member`,
 * verifying every row handle carries `data-sortable-handle` and `data-sortable-path`. */
const anchorsInList = (
  page: Page,
  member: string,
  rowPath: (anchor: string) => string,
): string[] => {
  const container = pageRoot(page)
    .querySelector(`[data-sortable-anchor="${member}"]`)
    ?.closest("[data-sortable]");
  if (!container) return [];
  return [...container.querySelectorAll("[data-sortable-anchor]")]
    .filter((el) => el.closest("[data-sortable]") === container)
    .map((el) => {
      const anchor = el.getAttribute("data-sortable-anchor") ?? "";
      expect(el.hasAttribute("data-sortable-handle")).toBe(true);
      expect(el.getAttribute("data-sortable-path")).toBe(rowPath(anchor));
      return anchor;
    });
};

/** Read the anchor submitted by a row's move-before or move-after control, or
 * null when that arrow is absent (e.g. up on the first row, down on the last). */
const arrowAnchor = (
  page: Page,
  rowPath: string,
  place: "after" | "before",
): string | null => {
  const action = `${rowPath}/move-${place}`;
  const root = pageRoot(page);
  const form = root.querySelector(`form[action="${action}"]`);
  if (form) {
    return (
      form.querySelector('input[name="anchor"]')?.getAttribute("value") ?? null
    );
  }
  const button = root.querySelector(`button[formaction="${action}"]`);
  return button?.getAttribute("value") ?? null;
};

/** Seed an image-backed record's three linked images in chosen order. */
const imageSubject = async (
  { app }: Shop,
  csrfToken: string,
  listPath: string,
  images: readonly [number, number, number],
  foreignImageId: number,
): Promise<OrderedSubject> => {
  const saved = await app.postRaw(listPath, {
    csrfToken,
    imageIds: images.map(String),
  });
  expect(saved.status).toBe(302);
  return {
    anchors: [String(images[0]), String(images[1]), String(images[2])],
    foreignAnchor: String(foreignImageId),
    listPath,
    missingRowPath: `${listPath}/999999`,
    moved: "Image moved",
    rowPath: (anchor) => `${listPath}/${anchor}`,
  };
};

/** Seed all 15 ordered lists in one shop, keyed by `ORDERED_LISTS`. */
const seedAllOrderedLists = async (
  shop: Shop,
): Promise<{
  csrfToken: string;
  subjects: Record<OrderedListKey, OrderedSubject>;
}> => {
  const { api, app } = shop;
  const csrfToken = await formToken(app);

  // Core entities reused across root lists, child lists, page items, and image tabs.
  const l1 = await addListing(api, { max_attendees: 10, name: "List A" });
  const l2 = await addListing(api, { max_attendees: 10, name: "List B" });
  const l3 = await addListing(api, { max_attendees: 10, name: "List C" });
  const groupId = await addGroup(api, "Ordered Group");
  const newsId = await seedNews(app, "Ordered News");

  const attr1 = await seedAttribute(api, "Attr A");
  const attr2 = await seedAttribute(api, "Attr B");
  const attr3 = await seedAttribute(api, "Attr C");
  const opt1 = await seedAttributeOption(api, attr1, "Opt A");
  const opt2 = await seedAttributeOption(api, attr1, "Opt B");
  const opt3 = await seedAttributeOption(api, attr1, "Opt C");
  const optForeign = await seedAttributeOption(api, attr2, "Other Opt");

  const q1 = await seedQuestion(api, "Question A?");
  const q2 = await seedQuestion(api, "Question B?");
  const q3 = await seedQuestion(api, "Question C?");
  const ans1 = await seedAnswer(api, q1, "Ans A");
  const ans2 = await seedAnswer(api, q1, "Ans B");
  const ans3 = await seedAnswer(api, q1, "Ans C");
  const ansForeign = await seedAnswer(api, q2, "Other Ans");

  const cat1 = await seedCategory(api, "Cat A");
  const cat2 = await seedCategory(api, "Cat B");
  const cat3 = await seedCategory(api, "Cat C");
  const catChild = await api.post("/api/admin/categories", {
    name: "Sub Cat",
    parent_category_id: cat1,
  });
  expect(catChild.status).toBe(201);
  const catForeign = (catChild.body as { category: { id: number } }).category
    .id;

  const p1 = await seedSitePage(api, "Page A", "page-a");
  const p2 = await seedSitePage(api, "Page B", "page-b");
  const p3 = await seedSitePage(api, "Page C", "page-c");
  const pSub = await seedSitePage(api, "Page Sub", "page-sub");

  for (const [itemType, itemId] of [
    ["listing", l1.id],
    ["group", groupId],
    ["page", pSub],
  ] as const) {
    const added = await app.postRaw(`/admin/site/pages/${p1}/items`, {
      csrfToken,
      itemId: String(itemId),
      itemType,
    });
    expect(added.status).toBe(302);
  }

  await seedStatus(api, "Status B");
  await seedStatus(api, "Status C");
  const statusPage = await app.get("/admin/settings/statuses");
  const statusAnchors = [
    ...statusPage.html.matchAll(/data-sortable-anchor="(\d+)"/g),
  ].map((match) => match[1]!);
  expect(statusAnchors).toHaveLength(3);

  const locId = await seedStockLocation(api, "ORD-1", "Ordered Shelf");
  const itemId = await seedStockItem(api, locId, "ORD-SKU", "Ordered Item");

  const img1 = (await uploadImage(api, "Pic 1")).id;
  const img2 = (await uploadImage(api, "Pic 2")).id;
  const img3 = (await uploadImage(api, "Pic 3")).id;
  const imgForeign = (await uploadImage(api, "Unlinked Pic")).id;
  const imgs: readonly [number, number, number] = [img1, img2, img3];

  const idSubject = (
    listPath: string,
    rowPrefix: string,
    ids: readonly [number, number, number],
    moved: string,
    foreignAnchor?: string,
  ): OrderedSubject => ({
    anchors: [String(ids[0]), String(ids[1]), String(ids[2])],
    foreignAnchor,
    listPath,
    missingRowPath: `${rowPrefix}/999999`,
    moved,
    rowPath: (anchor) => `${rowPrefix}/${anchor}`,
  });

  const subjects: Record<OrderedListKey, OrderedSubject> = {
    answer: idSubject(
      `/admin/questions/${q1}`,
      `/admin/questions/${q1}/answers`,
      [ans1, ans2, ans3],
      "Answer moved",
      String(ansForeign),
    ),
    attribute: idSubject(
      "/admin/attributes",
      "/admin/attributes",
      [attr1, attr2, attr3],
      "Attribute moved",
    ),
    attributeOption: idSubject(
      `/admin/attributes/${attr1}`,
      `/admin/attributes/${attr1}/options`,
      [opt1, opt2, opt3],
      "Option moved",
      String(optForeign),
    ),
    category: idSubject(
      "/admin/categories",
      "/admin/categories",
      [cat1, cat2, cat3],
      "Category order updated",
      String(catForeign),
    ),
    groupImage: await imageSubject(
      shop,
      csrfToken,
      `/admin/groups/${groupId}/images`,
      imgs,
      imgForeign,
    ),
    listing: idSubject(
      "/admin/listings",
      "/admin/listing",
      [l1.id, l2.id, l3.id],
      "Listing moved",
    ),
    listingImage: await imageSubject(
      shop,
      csrfToken,
      `/admin/listing/${l1.id}/images`,
      imgs,
      imgForeign,
    ),
    newsImage: await imageSubject(
      shop,
      csrfToken,
      `/admin/site/news/${newsId}/images`,
      imgs,
      imgForeign,
    ),
    question: idSubject(
      "/admin/questions",
      "/admin/questions",
      [q1, q2, q3],
      "Question moved",
    ),
    sitePage: idSubject(
      "/admin/site/pages",
      "/admin/site/pages",
      [p1, p2, p3],
      "Order updated",
    ),
    sitePageImage: await imageSubject(
      shop,
      csrfToken,
      `/admin/site/pages/${p1}/images`,
      imgs,
      imgForeign,
    ),
    sitePageItem: {
      anchors: [`listing:${l1.id}`, `group:${groupId}`, `page:${pSub}`],
      foreignAnchor: `listing:${l3.id}`,
      listPath: `/admin/site/pages/${p1}/items`,
      missingRowPath: `/admin/site/pages/${p1}/items/listing/999999`,
      moved: "Order updated",
      rowPath: (anchor) => {
        const [type, id] = anchor.split(":");
        return `/admin/site/pages/${p1}/items/${type}/${id}`;
      },
    },
    status: {
      anchors: [statusAnchors[0]!, statusAnchors[1]!, statusAnchors[2]!],
      listPath: "/admin/settings/statuses",
      missingRowPath: "/admin/settings/statuses/999999",
      moved: "Status moved",
      rowPath: (anchor) => `/admin/settings/statuses/${anchor}`,
    },
    stockItemImage: await imageSubject(
      shop,
      csrfToken,
      `/admin/stock/items/${itemId}/images`,
      imgs,
      imgForeign,
    ),
    stockLocationImage: await imageSubject(
      shop,
      csrfToken,
      `/admin/stock/locations/${locId}/images`,
      imgs,
      imgForeign,
    ),
  };

  return { csrfToken, subjects };
};

/** Exercise the full reorder contract on one ordered list. */
const expectOrderedList = async (
  shop: Shop,
  csrfToken: string,
  name: OrderedListKey,
  subject: OrderedSubject,
): Promise<void> => {
  const { app } = shop;
  const [a, b, c] = subject.anchors;
  const initial = await app.get(subject.listPath);
  expect(initial.status, `${name}: initial GET`).toBe(200);
  expect(
    anchorsInList(initial, a, subject.rowPath),
    `${name}: initial order`,
  ).toEqual([a, b, c]);

  // Boundary arrows: first has only down, middle has both, last has only up.
  expect(
    [
      arrowAnchor(initial, subject.rowPath(a), "before"),
      arrowAnchor(initial, subject.rowPath(a), "after"),
      arrowAnchor(initial, subject.rowPath(b), "before"),
      arrowAnchor(initial, subject.rowPath(b), "after"),
      arrowAnchor(initial, subject.rowPath(c), "before"),
      arrowAnchor(initial, subject.rowPath(c), "after"),
    ],
    `${name}: boundary arrows`,
  ).toEqual([null, b, a, c, b, null]);

  // move-after via the rendered HTML arrow control (form or inForm button): a after b -> [b, a, c]
  const afterRes = await app.submitPage(
    initial,
    `${subject.rowPath(a)}/move-after`,
  );
  const afterPage = await followTo(
    app,
    afterRes,
    subject.listPath,
    subject.moved,
  );
  expect(
    anchorsInList(afterPage, a, subject.rowPath),
    `${name}: after move-after`,
  ).toEqual([b, a, c]);

  // move-before: c before b -> [c, b, a]
  const beforeRes = await app.postRaw(`${subject.rowPath(c)}/move-before`, {
    anchor: b,
    csrfToken,
  });
  const beforePage = await followTo(
    app,
    beforeRes,
    subject.listPath,
    subject.moved,
  );
  expect(
    anchorsInList(beforePage, a, subject.rowPath),
    `${name}: after move-before`,
  ).toEqual([c, b, a]);

  // Stale / self / foreign-parent anchors refuse with stale flash and keep order.
  const badAnchors = [
    b,
    "999999",
    ...(subject.foreignAnchor === undefined ? [] : [subject.foreignAnchor]),
  ];
  for (const bad of badAnchors) {
    const staleRes = await app.postRaw(`${subject.rowPath(b)}/move-after`, {
      anchor: bad,
      csrfToken,
    });
    const stalePage = await followTo(
      app,
      staleRes,
      subject.listPath,
      STALE_MESSAGE,
      "error",
    );
    expect(
      anchorsInList(stalePage, a, subject.rowPath),
      `${name}: order kept after ${bad}`,
    ).toEqual([c, b, a]);
  }

  // Missing row answers 404.
  const missing = await app.postRaw(`${subject.missingRowPath}/move-after`, {
    anchor: b,
    csrfToken,
  });
  expect(missing.status, `${name}: missing row`).toBe(404);
};

describeWithEnv(
  "blackbox > ordered lists contract",
  { db: true, storage: "local" },
  () => {
    it("enforces arrows, move-after, move-before, stale refusals, and 404 across every ordered list", async () => {
      const shop = await openShop();
      const { csrfToken, subjects } = await seedAllOrderedLists(shop);
      const keys = Object.keys(ORDERED_LISTS) as OrderedListKey[];
      for (const name of keys) {
        await expectOrderedList(shop, csrfToken, name, subjects[name]);
      }
    });
  },
);
