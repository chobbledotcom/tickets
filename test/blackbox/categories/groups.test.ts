/**
 * Black-box tests for adding groups to categories (admin UI, admin JSON APIs,
 * public category pages, public JSON API) and group image cards in gallery mode.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { PREVIEW_IMAGES } from "#scripts/preview/fixtures.ts";
import {
  addTicket,
  CATEGORIES,
  categoryEditForm,
  deleteCategory,
  shopWithCategory,
  topLevel,
} from "#test/blackbox/categories/support.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { openShop } from "#test/blackbox/seed.ts";
import { refusedPage } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { paramsFromEntries } from "#test-utils/test-browser/helpers.ts";

const createGroupWithListing = async (
  api: Awaited<ReturnType<typeof openShop>>["api"],
  opts: {
    hidden?: boolean;
    isPackage?: boolean;
    listingName: string;
    name: string;
  },
) => {
  const created = await api.post("/api/admin/groups", {
    description: `${opts.name} description.`,
    hidden: opts.hidden ?? false,
    is_package: opts.isPackage ?? false,
    name: opts.name,
  });
  expect(created.status).toBe(201);
  const group = (created.body as { group: { id: number; slug: string } }).group;
  const listing = await api.post("/api/admin/listings", {
    group_ids: [group.id],
    max_attendees: 10,
    name: opts.listingName,
  });
  expect(listing.status).toBe(201);
  const listingRow = (listing.body as { listing: { id: number } }).listing;
  return { group, listingId: listingRow.id };
};

describeWithEnv(
  "category groups and group image cards",
  { db: true, storage: "local" },
  () => {
    it("keeps the group edits when the owner must choose another slug", async () => {
      const { api, app, category } = await shopWithCategory("Walks");
      const { group: other } = await createGroupWithListing(api, {
        listingName: "Morning",
        name: "Early walks",
      });
      const { group } = await createGroupWithListing(api, {
        listingName: "Evening",
        name: "Late walks",
      });
      const path = `/admin/groups/${group.id}/edit`;
      const draft = {
        categoryIds: String(category.id),
        description: "    New details & directions",
        maxAttendees: "18",
        name: "Sunset walks",
        showHiddenListings: null,
        slug: other.slug,
      };
      const refused = refusedPage(await app.submit(path, draft), 409);
      expect(refused.html).toContain("Slug is already in use");
      const fields = paramsFromEntries(refused.html);
      for (const [name, value] of Object.entries(draft)) {
        expect(fields.get(name), name).toBe(value);
      }
      const retry = await app.submitPage(refused, path, {
        slug: "sunset-walks",
      });
      expect(retry.status).toBe(303);
      const saved = paramsFromEntries((await app.get(path)).html);
      expect(saved.get("description")).toBe(draft.description);
      expect(saved.get("categoryIds")).toBe(draft.categoryIds);
    });

    it("links groups from category edit and group forms, shows them on overview and public category page, and cleans up on delete", async () => {
      const { api, app, category } = await shopWithCategory("Festivals");
      const { group: visibleGroup } = await createGroupWithListing(api, {
        listingName: "Day Pass",
        name: "Weekend Group",
      });
      const { group: hiddenGroup } = await createGroupWithListing(api, {
        hidden: true,
        listingName: "Secret Pass",
        name: "Hidden Group",
      });
      const { group: packageGroup } = await createGroupWithListing(api, {
        isPackage: true,
        listingName: "Bundle Seat",
        name: "VIP Bundle",
      });

      // Link visible, hidden, and package groups from the category edit page.
      const { action, page, pagePath } = await categoryEditForm(
        app,
        category.id,
      );
      expect(page.html).toContain('name="groupIds"');
      expect(page.html).toContain("Weekend Group");
      const saved = await app.submit(
        pagePath,
        {
          groupIds: [
            String(visibleGroup.id),
            String(hiddenGroup.id),
            String(packageGroup.id),
          ],
        },
        action,
      );
      expect(saved.status).toBe(303);

      // Overview shows linked groups; list shows group count.
      const overview = await app.get(`${CATEGORIES}/${category.id}`);
      expect(overview.html).toContain("Weekend Group");
      expect(overview.html).toContain("VIP Bundle");
      const list = await app.get(CATEGORIES);
      expect(list.html).toMatch(/Festivals<\/a><\/td><td>0<\/td><td>3<\/td>/);

      // Public category page shows visible regular group and package, omitting hidden group.
      const publicPage = await app.get(`/category/${category.slug}`);
      expect(publicPage.status).toBe(200);
      expect(publicPage.html).toContain("Weekend Group");
      expect(publicPage.html).toContain("VIP Bundle");
      expect(publicPage.html).toContain(`/ticket/${visibleGroup.slug}`);
      expect(publicPage.html).toContain(`/ticket/${packageGroup.slug}`);
      expect(publicPage.html).not.toContain("Hidden Group");

      // Assign a category from the Group create and edit forms.
      const other = await topLevel(app, "Comedy");
      const newGroupPage = await app.get("/admin/groups/new");
      expect(newGroupPage.html).toContain('name="categoryIds"');
      const createdGroup = await app.submit(
        "/admin/groups/new",
        { categoryIds: String(other.id), name: "Standup Pass" },
        "/admin/groups",
      );
      expect(createdGroup.status).toBe(303);
      const createdId = Number(
        createdGroup.location?.match(/\/admin\/groups\/(\d+)/)?.[1],
      );
      const createdEdit = await app.get(`/admin/groups/${createdId}/edit`);
      expect(createdEdit.html).toMatch(
        new RegExp(
          `<input[^>]*name="categoryIds"[^>]*value="${other.id}"[^>]*checked|<input[^>]*checked[^>]*name="categoryIds"[^>]*value="${other.id}"`,
        ),
      );

      // Invalid groupIds on category edit and invalid categoryIds on group create are refused.
      const badGroupChoice = await app.submit(
        pagePath,
        { groupIds: "not-an-id" },
        action,
      );
      expect(badGroupChoice.status).toBe(422);

      const badGroupCat = await app.submit(
        "/admin/groups/new",
        {
          categoryIds: [String(other.id), "not-an-id"],
          name: "Broken Cat Group",
          showHiddenListings: null,
        },
        "/admin/groups",
      );
      expect(refusedPage(badGroupCat).html).toContain('action="/admin/groups"');
      const draft = paramsFromEntries(badGroupCat.html);
      expect(draft.getAll("categoryIds")).toEqual([String(other.id)]);
      expect(draft.has("showHiddenListings")).toBe(false);

      // Edit the created group to clear its category links.
      const clearedGroup = await app.submit(`/admin/groups/${createdId}/edit`, {
        categoryIds: null,
        name: "Standup Pass",
        slug: "standup-pass",
      });
      expect(clearedGroup.status).toBe(303);
      expect(
        (
          (await api.get(`/api/admin/groups/${createdId}`)).body as {
            group: { category_ids: number[] };
          }
        ).group.category_ids,
      ).toEqual([]);

      // Deleting a linked group updates the category's count and clears the link.
      const deletedGroup = await app.submit(
        `/admin/groups/${visibleGroup.id}/delete`,
        { confirmIdentifier: "Weekend Group" },
      );
      expect(deletedGroup.status).toBe(303);
      expect((await app.get(CATEGORIES)).html).toMatch(
        /Festivals<\/a><\/td><td>0<\/td><td>2<\/td>/,
      );

      // Deleting the category keeps the remaining group intact.
      expect((await deleteCategory(app, category.id, "Festivals")).status).toBe(
        303,
      );
      expect((await app.get(`/admin/groups/${packageGroup.id}`)).status).toBe(
        200,
      );
    });

    it("exposes group_ids on /api/admin/categories, category_ids on /api/admin/groups, and groups on /api/categories/:slug", async () => {
      const { api, app } = await openShop();
      await app.submit(
        "/admin/settings/advanced",
        { showPublicApi: "true" },
        "/admin/settings/show-public-api",
      );
      const { group, listingId } = await createGroupWithListing(api, {
        isPackage: true,
        listingName: "Stage Ticket",
        name: "Stage Pass",
      });

      const catRes = await api.post("/api/admin/categories", {
        group_ids: [group.id],
        name: "Live",
      });
      expect(catRes.status).toBe(201);
      const cat = (
        catRes.body as {
          category: { group_ids: number[]; id: number; slug: string };
        }
      ).category;
      expect(cat.group_ids).toEqual([group.id]);

      // Refuses non-existent group_ids.
      expect(
        (
          await api.post("/api/admin/categories", {
            group_ids: [999999],
            name: "Bad",
          })
        ).status,
      ).toBe(422);

      const groupPath = `/api/admin/groups/${group.id}`;
      const updated = await api.put(groupPath, {
        package_members: [{ listing_id: listingId, price: 100 }],
      });
      expect(updated.status).toBe(200);
      const before = await api.get(groupPath);
      expect(before.body).toMatchObject({
        group: {
          category_ids: [cat.id],
          name: "Stage Pass",
          package_members: [{ listing_id: listingId, price: 100, quantity: 1 }],
        },
      });

      const badCatOnGroup = await api.put(groupPath, {
        category_ids: [999999],
        name: "Rejected Name",
        package_members: [{ listing_id: listingId, price: 200 }],
      });
      expect(badCatOnGroup.status).toBe(422);
      expect(badCatOnGroup.body).toEqual({
        error: "category_ids must name existing categories",
      });
      expect((await api.get(groupPath)).body).toEqual(before.body);

      // Public category API returns linked bookable groups.
      const pubRes = await inProcess(
        new Request(`http://localhost/api/categories/${cat.slug}`, {
          headers: { host: "localhost" },
        }),
      );
      expect(pubRes.status).toBe(200);
      const pubJson = (await pubRes.json()) as {
        category: { groups: { name: string; slug: string; url: string }[] };
      };
      expect(pubJson.category.groups).toEqual([
        {
          description: "Stage Pass description.",
          name: "Stage Pass",
          slug: group.slug,
          url: `/ticket/${group.slug}`,
        },
      ]);

      // Turn Categories off after removing the category, and verify group API & form gating.
      const deletedCat = await api.del(`/api/admin/categories/${cat.id}`, {
        confirm_identifier: "Live",
      });
      expect(deletedCat.status).toBe(200);
      await app.submit("/admin/features/categories", { enabled: null });

      const groupWhileOff = await api.get(`/api/admin/groups/${group.id}`);
      expect(groupWhileOff.status).toBe(200);
      expect(
        "category_ids" in (groupWhileOff.body as { group: object }).group,
      ).toBe(false);

      const blockedGroupWrite = await api.put(`/api/admin/groups/${group.id}`, {
        category_ids: [],
      });
      expect(blockedGroupWrite.status).toBe(422);
      expect(blockedGroupWrite.body).toEqual({
        error: "category_ids needs categories turned on",
      });

      const newGroupOff = await app.get("/admin/groups/new");
      expect(newGroupOff.html).not.toContain('name="categoryIds"');
      const editGroupOff = await app.get(`/admin/groups/${group.id}/edit`);
      expect(editGroupOff.html).not.toContain('name="categoryIds"');
      const blockedForm = await app.submit(
        "/admin/groups/new",
        { categoryIds: "1", name: "Sneaky Group" },
        "/admin/groups",
      );
      expect(refusedPage(blockedForm).html).toContain('action="/admin/groups"');
    });

    it("renders linked groups and packages as image cards on /category/:slug in card display mode", async () => {
      const { api, app, category } = await shopWithCategory("Shows");
      const solo = await addTicket(api, "Solo Show");
      const { group: regularGroup } = await createGroupWithListing(api, {
        listingName: "Evening Slot",
        name: "Evening Slots",
      });
      const { group: packageGroup } = await createGroupWithListing(api, {
        isPackage: true,
        listingName: "Combo Seat",
        name: "Dinner Combo",
      });

      const uploaded = await api.post(
        "/api/admin/images",
        PREVIEW_IMAGES[0].body,
      );
      expect(uploaded.status).toBe(201);
      const imageId = (uploaded.body as { image: { id: number } }).image.id;
      expect(
        (
          await api.put(`/api/admin/images/${imageId}`, {
            items: [{ item_id: regularGroup.id, item_type: "group" }],
          })
        ).status,
      ).toBe(200);

      await api.put(`/api/admin/categories/${category.id}`, {
        group_ids: [regularGroup.id, packageGroup.id],
        listing_ids: [solo.id],
      });
      await app.submit("/admin/site/listings", { listingMode: "image" });

      const categoryHtml = (await app.get(`/category/${category.slug}`)).html;
      expect(categoryHtml).toContain('class="card-grid"');
      expect(categoryHtml).toContain(
        `<a class="card" href="/ticket/${regularGroup.slug}">`,
      );
      expect(categoryHtml).toContain(
        `<a class="card" href="/ticket/${packageGroup.slug}">`,
      );
      expect(categoryHtml).toContain(
        `alt="${PREVIEW_IMAGES[0].body.alt_text}"`,
      );
    });
  },
);
