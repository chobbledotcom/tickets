/**
 * Black-box tests for the categories admin JSON API (/api/admin/categories),
 * listing category_ids over /api/admin/listings, and the public categories
 * JSON API (/api/categories, /api/categories/:slug).
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { CategoryRowSchema } from "#shared/records/category-body.ts";
import type { Api } from "#test/blackbox/api.ts";
import { addTicket, openShop } from "#test/blackbox/categories-support.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import {
  PublicCategoryDetailSchema,
  PublicCategorySummarySchema,
} from "#test-utils/api-schemas.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const ADMIN_CATEGORIES = "/api/admin/categories";
const ADMIN_LISTINGS = "/api/admin/listings";
const PUBLIC_CATEGORIES = "/api/categories";

const CategoryAnswer = v.strictObject({ category: CategoryRowSchema });
const CategoryListAnswer = v.strictObject({
  categories: v.array(CategoryRowSchema),
});
const ListingRow = v.object({
  category_ids: v.array(v.number()),
  id: v.number(),
});
const ListingAnswer = v.strictObject({ listing: ListingRow });
const ListingWithoutCategoriesAnswer = v.strictObject({
  listing: v.object({ category_ids: v.optional(v.never()), id: v.number() }),
});
const ListingListAnswer = v.object({
  listings: v.array(ListingRow),
});
const PublicCategoryListAnswer = v.strictObject({
  categories: v.array(PublicCategorySummarySchema),
});
const PublicCategoryDetailAnswer = v.strictObject({
  category: PublicCategoryDetailSchema,
});

/** Request one public JSON API path with no auth. */
const publicGet = async (
  path: string,
): Promise<{ body: Record<string, unknown>; status: number }> => {
  const response = await inProcess(
    new Request(`http://localhost${path}`, { headers: { host: "localhost" } }),
  );
  return { body: await response.json(), status: response.status };
};

const addCategory = async (api: Api, body: Record<string, unknown>) => {
  const answer = await api.post(ADMIN_CATEGORIES, body);
  expect(answer.status).toBe(201);
  return v.parse(CategoryAnswer, answer.body).category;
};

const removeCategory = (api: Api, id: number, confirm_identifier: string) =>
  // single-assignment-ignore: the API client sends a DELETE request
  api.delete(`${ADMIN_CATEGORIES}/${id}`, { confirm_identifier });

describeWithEnv("categories admin and public JSON API", { db: true }, () => {
  it("creates, lists in tree order, reads, updates, and deletes categories over the admin API", async () => {
    const { api } = await openShop();
    const first = await addTicket(api, "First Show");
    const second = await addTicket(api, "Second Show");

    const parent = await addCategory(api, {
      description: "Live performances.",
      listing_ids: [second.id, first.id],
      name: "Shows",
      sort_order: 2,
    });
    expect(parent).toMatchObject({
      description: "Live performances.",
      listing_ids: [second.id, first.id],
      name: "Shows",
      parent_category_id: null,
      sort_order: 2,
    });
    expect("slug_index" in parent).toBe(false);

    await addCategory(api, { name: "Classes", sort_order: 1 });
    const child = await addCategory(api, {
      name: "Drama",
      parent_category_id: parent.id,
      sort_order: 0,
    });

    const listed = await api.get(ADMIN_CATEGORIES);
    expect(listed.status).toBe(200);
    const rows = v.parse(CategoryListAnswer, listed.body).categories;
    expect(rows.map((row) => [row.name, row.parent_category_id])).toEqual([
      ["Classes", null],
      ["Shows", null],
      ["Drama", parent.id],
    ]);

    const fetched = await api.get(`${ADMIN_CATEGORIES}/${parent.id}`);
    expect(fetched.status).toBe(200);
    expect(v.parse(CategoryAnswer, fetched.body).category).toEqual(parent);

    // Partial update keeps omitted description, parent, sort_order, slug, and listing_ids.
    const renamed = await api.put(`${ADMIN_CATEGORIES}/${parent.id}`, {
      name: "Live Shows",
    });
    expect(renamed.status).toBe(200);
    expect(v.parse(CategoryAnswer, renamed.body).category).toEqual({
      ...parent,
      name: "Live Shows",
    });

    // Update slug, parent, sort_order, and listing_ids.
    const moved = await api.put(`${ADMIN_CATEGORIES}/${child.id}`, {
      listing_ids: [first.id],
      parent_category_id: null,
      slug: "Drama Club",
      sort_order: 5,
    });
    expect(moved.status).toBe(200);
    expect(v.parse(CategoryAnswer, moved.body).category).toMatchObject({
      listing_ids: [first.id],
      name: "Drama",
      parent_category_id: null,
      slug: "drama-club",
      sort_order: 5,
    });

    // Wrong confirmation name refuses delete; matching name removes the category and keeps its listings.
    const wrongDelete = await removeCategory(api, child.id, "Wrong Name");
    expect(wrongDelete.status).toBe(400);
    const deleted = await removeCategory(api, child.id, "Drama");
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ status: "ok" });
    expect((await api.get(`${ADMIN_LISTINGS}/${first.id}`)).status).toBe(200);
    expect((await api.get(`${ADMIN_CATEGORIES}/${child.id}`)).status).toBe(404);
  });

  it("refuses invalid bodies, bad slugs, missing parents, cycles, and deleting a parent category", async () => {
    const { api } = await openShop();
    const root = await addCategory(api, { name: "Root" });
    const mid = await addCategory(api, {
      name: "Mid",
      parent_category_id: root.id,
    });
    const leaf = await addCategory(api, {
      name: "Leaf",
      parent_category_id: mid.id,
    });

    const badEmptyName = await api.put(`${ADMIN_CATEGORIES}/${root.id}`, {
      name: "   ",
    });
    expect(badEmptyName.status).toBe(400);
    expect(badEmptyName.body).toEqual({ error: "name cannot be empty" });

    const badSortOrder = await api.put(`${ADMIN_CATEGORIES}/${root.id}`, {
      sort_order: -1,
    });
    expect(badSortOrder.status).toBe(400);

    const badParent = await api.post(ADMIN_CATEGORIES, {
      name: "Bad Parent",
      parent_category_id: "abc",
    });
    expect(badParent.status).toBe(400);
    expect(badParent.body).toEqual({
      error: "parent_category_id must be a positive integer or null",
    });

    const missingParent = await api.post(ADMIN_CATEGORIES, {
      name: "Orphan",
      parent_category_id: 999999,
    });
    expect(missingParent.status).toBe(400);

    const badListings = await api.post(ADMIN_CATEGORIES, {
      listing_ids: [999999],
      name: "Bad Links",
    });
    expect(badListings.status).toBe(400);

    const selfCycle = await api.put(`${ADMIN_CATEGORIES}/${root.id}`, {
      parent_category_id: root.id,
    });
    expect(selfCycle.status).toBe(400);

    const deepCycle = await api.put(`${ADMIN_CATEGORIES}/${root.id}`, {
      parent_category_id: leaf.id,
    });
    expect(deepCycle.status).toBe(400);

    const badSlug = await api.put(`${ADMIN_CATEGORIES}/${root.id}`, {
      slug: "bad slug!!!",
    });
    expect(badSlug.status).toBe(400);

    const dupSlug = await api.put(`${ADMIN_CATEGORIES}/${mid.id}`, {
      slug: root.slug,
    });
    expect(dupSlug.status).toBe(400);

    // Deleting a category that still has children is refused.
    const blockedDelete = await removeCategory(api, root.id, "Root");
    expect(blockedDelete.status).toBe(400);
  });

  it("links and hydrates category_ids on /api/admin/listings and gates everything when Categories is off", async () => {
    const { api, app } = await openShop();
    const workshops = await addCategory(api, { name: "Workshops" });
    const talks = await addCategory(api, { name: "Talks" });

    const created = await api.post(ADMIN_LISTINGS, {
      category_ids: [workshops.id],
      max_attendees: 10,
      name: "Printmaking",
    });
    expect(created.status).toBe(201);
    const createdListing = v.parse(ListingAnswer, created.body).listing;
    expect(createdListing.category_ids).toEqual([workshops.id]);

    const updated = await api.put(`${ADMIN_LISTINGS}/${createdListing.id}`, {
      category_ids: [workshops.id, talks.id],
    });
    expect(updated.status).toBe(200);
    expect(v.parse(ListingAnswer, updated.body).listing.category_ids).toEqual([
      workshops.id,
      talks.id,
    ]);

    const listed = await api.get(ADMIN_LISTINGS);
    expect(listed.status).toBe(200);
    expect(
      v.parse(ListingListAnswer, listed.body).listings[0]?.category_ids,
    ).toEqual([workshops.id, talks.id]);

    const badCategoryId = await api.put(
      `${ADMIN_LISTINGS}/${createdListing.id}`,
      { category_ids: [999999] },
    );
    expect(badCategoryId.status).toBe(400);
    expect(badCategoryId.body).toEqual({
      error: "category_ids must name existing categories",
    });

    const docsOn = await app.get("/admin/api-keys/docs");
    expect(docsOn.html).toContain("/api/categories");
    expect(docsOn.html).toContain("/api/admin/categories");

    // Clear categories so the feature can be disabled, then verify feature-off gating.
    expect((await removeCategory(api, workshops.id, "Workshops")).status).toBe(
      200,
    );
    expect((await removeCategory(api, talks.id, "Talks")).status).toBe(200);
    await app.submit("/admin/features/categories", { enabled: null });

    expect((await api.get(ADMIN_CATEGORIES)).status).toBe(403);
    const listingWhileOff = await api.get(
      `${ADMIN_LISTINGS}/${createdListing.id}`,
    );
    expect(listingWhileOff.status).toBe(200);
    expect(() =>
      v.parse(ListingWithoutCategoriesAnswer, listingWhileOff.body),
    ).not.toThrow();

    const blockedWrite = await api.put(
      `${ADMIN_LISTINGS}/${createdListing.id}`,
      { category_ids: [] },
    );
    expect(blockedWrite.status).toBe(400);
    expect(blockedWrite.body).toEqual({
      error: "category_ids needs categories turned on",
    });

    const docsOff = await app.get("/admin/api-keys/docs");
    expect(docsOff.html).not.toContain("/api/categories");
    expect(docsOff.html).not.toContain("/api/admin/categories");
  });

  it("exposes the category tree and per-category public listings over the public JSON API", async () => {
    const { api, app } = await openShop();
    expect(
      (
        await app.submit(
          "/admin/settings?theme=address",
          { showPublicApi: "true" },
          "/admin/settings/show-public-api",
        )
      ).status,
    ).toBe(302);
    const first = await addTicket(api, "Alpha Talk");
    const second = await addTicket(api, "Beta Talk");
    const deactivated = await addTicket(api, "Cancelled Talk");
    expect(
      (await api.post(`${ADMIN_LISTINGS}/${deactivated.id}/deactivate`, {}))
        .status,
    ).toBe(200);
    const hidden = await api.post(ADMIN_LISTINGS, {
      hidden: true,
      max_attendees: 10,
      name: "Secret Talk",
    });
    const hiddenId = v.parse(ListingAnswer, hidden.body).listing.id;

    const root = await addCategory(api, {
      description: "Main programme.",
      listing_ids: [second.id, hiddenId, deactivated.id, first.id],
      name: "Talks",
      sort_order: 1,
    });
    await api.put(`${ADMIN_CATEGORIES}/${root.id}`, { slug: "talks" });

    const child = await addCategory(api, {
      description: "Evening Q&A.",
      name: "Q&A",
      parent_category_id: root.id,
      sort_order: 1,
    });
    await api.put(`${ADMIN_CATEGORIES}/${child.id}`, { slug: "qa" });

    // CORS preflight works on both public category paths.
    for (const path of [PUBLIC_CATEGORIES, `${PUBLIC_CATEGORIES}/talks`]) {
      const preflight = await inProcess(
        new Request(`http://localhost${path}`, {
          headers: { host: "localhost" },
          method: "OPTIONS",
        }),
      );
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    }

    // List categories in tree order without internal DB IDs.
    const list = await publicGet(PUBLIC_CATEGORIES);
    expect(list.status).toBe(200);
    expect(v.parse(PublicCategoryListAnswer, list.body)).toEqual({
      categories: [
        {
          depth: 0,
          description: "Main programme.",
          name: "Talks",
          parentSlug: null,
          slug: "talks",
          url: "/category/talks",
        },
        {
          depth: 1,
          description: "Evening Q&A.",
          name: "Q&A",
          parentSlug: "talks",
          slug: "qa",
          url: "/category/qa",
        },
      ],
    });

    // Category detail returns child categories and public listings in category
    // order, omitting hidden and inactive listings.
    const detail = await publicGet(`${PUBLIC_CATEGORIES}/talks`);
    expect(detail.status).toBe(200);
    const category = v.parse(PublicCategoryDetailAnswer, detail.body).category;
    expect(category).toMatchObject({
      children: [
        {
          description: "Evening Q&A.",
          name: "Q&A",
          slug: "qa",
          url: "/category/qa",
        },
      ],
      description: "Main programme.",
      name: "Talks",
      parentSlug: null,
      slug: "talks",
      url: "/category/talks",
    });
    expect(category.listings.map((item) => item.name)).toEqual([
      "Beta Talk",
      "Alpha Talk",
    ]);

    // Child category reports its parentSlug and empty children/listings.
    const childDetail = await publicGet(`${PUBLIC_CATEGORIES}/qa`);
    expect(childDetail.status).toBe(200);
    expect(
      v.parse(PublicCategoryDetailAnswer, childDetail.body).category,
    ).toEqual({
      children: [],
      description: "Evening Q&A.",
      listings: [],
      name: "Q&A",
      parentSlug: "talks",
      slug: "qa",
      url: "/category/qa",
    });

    // Missing slug answers 404.
    const missing = await publicGet(`${PUBLIC_CATEGORIES}/does-not-exist`);
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: "Category not found" });

    // Feature-off hides both public endpoints with 404.
    await removeCategory(api, child.id, "Q&A");
    await removeCategory(api, root.id, "Talks");
    await app.submit("/admin/features/categories", { enabled: null });
    expect((await publicGet(PUBLIC_CATEGORIES)).status).toBe(404);
    expect((await publicGet(`${PUBLIC_CATEGORIES}/talks`)).status).toBe(404);
  });
});
