/**
 * Regression suite for unified admin surface gates across JSON API routes,
 * storage-backed routes, closed-field refusals, and live host capabilities.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { ItemLinksAnswerSchema } from "#shared/admin-api-item-links.ts";
import {
  createSessionApi,
  expectApiError,
  expectJson,
} from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import {
  addGroup,
  addImage,
  addListing,
  openShop,
  uploadImage,
} from "#test/blackbox/seed.ts";
import {
  followed,
  formToken,
  openBareApiShop,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import {
  seedSitePage,
  seedStockItem,
  seedStockLocation,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { withStorageDisabled } from "#test-utils/mocks.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

const FixedTermsEnvelope = v.object({
  page: v.object({ content: v.string(), name: v.literal("terms") }),
});

const ImageEnvelope = v.object({
  image: v.object({
    items: v.array(v.object({ item_id: v.number(), item_type: v.string() })),
  }),
});

const InspectLocationEnvelope = v.object({
  allowed_events: v.array(v.string()),
  location: v.record(v.string(), v.unknown()),
});

describeWithEnv(
  "blackbox > API and storage surface gates",
  { db: true, storage: "local" },
  () => {
    it("keeps /api/admin/site-pages/terms open to owners with site off, while gating site pages", async () => {
      const { api } = await openBareApiShop();

      expectApiError(
        await api.get("/api/admin/site-pages"),
        403,
        "The site feature is disabled. Turn it on in Settings, then try again.",
      );
      expectApiError(
        await api.get("/api/admin/site-pages/home"),
        403,
        "The site feature is disabled. Turn it on in Settings, then try again.",
      );

      expect(
        expectJson(
          await api.put("/api/admin/site-pages/terms", {
            content: "Always editable",
          }),
          200,
          FixedTermsEnvelope,
        ).page.content,
      ).toBe("Always editable");
      expect(
        expectJson(
          await api.get("/api/admin/site-pages/terms"),
          200,
          FixedTermsEnvelope,
        ).page.content,
      ).toBe("Always editable");
    });

    it("checks role and CSRF before disabled-feature refusal on JSON API routes", async () => {
      const { app } = await openBareApiShop();
      const csrf = await formToken(app);
      const { cookie: editorCookie } = await createTestEditorSession();
      const editorApi = createSessionApi(inProcess, editorCookie, csrf);

      expectApiError(
        await editorApi.get("/api/admin/attributes"),
        403,
        "Forbidden",
      );

      const badCsrfApi = createSessionApi(
        inProcess,
        app.cookieHeader(),
        "invalid-csrf-token",
      );
      expectApiError(
        await badCsrfApi.post("/api/admin/attributes", { name: "Size" }),
        403,
        "Forbidden",
      );
    });

    it("gates external links on role and feature before syntax or lookup validation", async () => {
      const { api, app } = await openShop();
      const csrf = await formToken(app);
      const listing = await addListing(api, {
        max_attendees: 10,
        name: "External Show",
      });
      const managerApi = createSessionApi(
        inProcess,
        await createTestManagerSession(),
        csrf,
      );
      const editorApi = createSessionApi(
        inProcess,
        (await createTestEditorSession()).cookie,
        csrf,
      );

      const expectReviewRefusal = async (
        client: typeof api,
        message: string,
      ) => {
        for (const source of [999_999, "not-a-number"]) {
          const answer = await client.post("/api/admin/reviews", {
            date: "2026-01-01",
            external_id: "REV-1",
            external_source_id: source,
            name: "Reviewer",
            rating: 5,
            text: "Great",
          });
          expectApiError(answer, 403, message);
        }
      };
      expectApiError(
        await managerApi.post("/api/admin/attendees", {
          external_id: "EXT-1",
          external_source_id: "not-a-number",
          listing_id: listing.id,
          name: "Guest",
        }),
        403,
        "Only the owner can link a customer to an external source.",
      );
      await expectReviewRefusal(
        editorApi,
        "Only the owner can link a review to an external source.",
      );

      // With externalSources off, even an owner receives the feature refusal before lookup/syntax errors.
      await toggleFeature(app, csrf, "externalSources", false);
      expectApiError(
        await api.post("/api/admin/attendees", {
          external_id: "EXT-1",
          external_source_id: "not-a-number",
          listing_id: listing.id,
          name: "Guest",
        }),
        403,
        "The external sources feature is disabled. Turn it on in Settings, then try again.",
      );
      await expectReviewRefusal(
        api,
        "The external sources feature is disabled. Turn it on in Settings, then try again.",
      );
    });

    it("enforces closed feature fields before Valibot validation while keeping 404 on missing ids", async () => {
      const { api } = await openBareApiShop();
      const groupId = await addGroup(api, "Ungated Group");
      const disabled = "category_ids needs categories turned on";

      expectApiError(
        await api.post("/api/admin/groups", {
          category_ids: "not-an-array",
          name: "Bad Cat",
        }),
        400,
        disabled,
      );
      expectApiError(
        await api.put("/api/admin/groups/999999", {
          category_ids: "not-an-array",
        }),
        404,
        "Group not found",
      );
      expectApiError(
        await api.put(`/api/admin/groups/${groupId}`, {
          category_ids: "not-an-array",
        }),
        400,
        disabled,
      );
    });

    it("strips attribute_option_ids when attributes is off and hides location events from scanner inspect", async () => {
      const { api, app, csrfToken } = await openBareApiShop();
      await toggleFeature(app, csrfToken, "warehouse", true);
      const locationId = await seedStockLocation(api, "LOC-1", "Main Bay");
      const itemId = await seedStockItem(api, locationId, "ITM-1", "Lantern");

      const item = (await api.get(`/api/admin/stock-items/${itemId}`)).body as {
        item: Record<string, unknown>;
      };
      const location = (
        await api.get(`/api/admin/stock-locations/${locationId}`)
      ).body as { location: Record<string, unknown> };
      expect(Object.hasOwn(item.item, "attribute_option_ids")).toBe(false);
      expect(Object.hasOwn(location.location, "attribute_option_ids")).toBe(
        false,
      );

      // Scanner inspecting a location gets no allowed_events and no attribute_option_ids.
      const scannerApi = createSessionApi(
        inProcess,
        (await createTestScannerSession()).cookie,
        csrfToken,
      );
      const inspected = expectJson(
        await scannerApi.get(
          `/api/admin/warehouse/inspect?kind=stock_location&id=${locationId}`,
        ),
        200,
        InspectLocationEnvelope,
      );
      expect(inspected.allowed_events).toEqual([]);
      expect(Object.hasOwn(inspected.location, "attribute_option_ids")).toBe(
        false,
      );
    });

    it("keeps hidden Site links on the form but replaces them on an explicit API write", async () => {
      const { api, app } = await openShop();
      const csrf = await formToken(app);
      const listing = await addListing(api, {
        max_attendees: 5,
        name: "Linked Show",
      });
      const pageId = await seedSitePage(api, "Gallery Page", "gallery-page");
      const page = { item_id: pageId, item_type: "page" } as const;
      const show = { item_id: listing.id, item_type: "listing" } as const;
      const imageId = await addImage(api, "Banner", page);
      const posterId = await addImage(api, "Poster", page);
      const edit = `/admin/images/${imageId}/edit`;
      const image = `/api/admin/images/${imageId}`;
      const poster = `/api/admin/images/${posterId}`;
      const expectTargets = async (site: boolean) => {
        const links = expectJson(
          await api.get("/api/admin/item-links"),
          200,
          ItemLinksAnswerSchema,
        )["item-links"];
        expect(links).toContainEqual(
          expect.objectContaining({ id: listing.id, type: "listing" }),
        );
        const form = await app.get(edit);
        expect(form.status).toBe(200);
        expect(form.html).toContain(`value="listing:${listing.id}"`);
        const pageValue = `value="page:${pageId}"`;
        if (site) {
          expect(links).toContainEqual(
            expect.objectContaining({ id: pageId, type: "page" }),
          );
          expect(form.html).toContain(pageValue);
        } else {
          expect(
            links.filter(({ type }) => type === "page" || type === "news"),
          ).toEqual([]);
          expect(form.html).not.toContain(pageValue);
        }
      };

      await expectTargets(true);
      await toggleFeature(app, csrf, "site", false);
      await expectTargets(false);
      const disabled =
        "The site feature is disabled. Turn it on in Settings, then try again.";
      const editor = createSessionApi(
        inProcess,
        (await createTestEditorSession()).cookie,
        csrf,
      );
      for (const client of [api, editor]) {
        expectApiError(
          await client.put(image, { items: [page, show] }),
          403,
          disabled,
        );
      }
      const refused = await app.submit(edit, {
        imageItems: `page:${pageId}`,
        name: "Refused",
      });
      expect((await followed(app, refused)).html).toContain(disabled);
      expectApiError(
        await api.post("/api/admin/reviews", {
          date: "2026-06-01",
          items: [page],
          name: "Ada",
          rating: 5,
          text: "Blocked while Site is off",
        }),
        403,
        disabled,
      );
      const createdReview = await api.post("/api/admin/reviews", {
        date: "2026-06-01",
        items: [show],
        name: "Ada",
        rating: 5,
        text: "Allowed while Site is off",
      });
      expect(createdReview.status).toBe(201);
      const reviewId = (createdReview.body as { review: { id: number } }).review
        .id;
      expectApiError(
        await api.put(`/api/admin/reviews/${reviewId}`, { items: [page] }),
        403,
        disabled,
      );

      const saved = await app.submit(edit, {
        altText: "Updated alt",
        imageItems: `listing:${listing.id}`,
        name: "Banner",
      });
      expect((await followed(app, saved)).html).toContain("Image updated");
      const omitted = await api.put(poster, { name: "Renamed" });
      expect(expectJson(omitted, 200, ImageEnvelope).image.items).toEqual([
        page,
      ]);
      const replaced = await api.put(poster, { items: [show] });
      expect(expectJson(replaced, 200, ImageEnvelope).image.items).toEqual([
        show,
      ]);

      const manager = createSessionApi(
        inProcess,
        await createTestManagerSession(),
        csrf,
      );
      expectApiError(
        await manager.put(poster, { items: [page] }),
        403,
        "Only an owner or editor can link an image to a news post or a page.",
      );
      expectApiError(
        await editor.put(image, {
          items: [page, { item_id: 1, item_type: "stock_item" }],
        }),
        403,
        "Only staff can link an image to a stock item or a location.",
      );
      await toggleFeature(app, csrf, "site", true);
      await expectTargets(true);
      for (const [path, expected] of [
        [image, [show, page]],
        [poster, [show]],
      ] as const) {
        const stored = expectJson(await api.get(path), 200, ImageEnvelope);
        expect(stored.image.items).toEqual(expected);
      }
    });

    it("refuses storage-dependent API, reorder, and delete routes when storage is off", async () => {
      const { api, app } = await openShop();
      const csrf = await formToken(app);
      const listing = await addListing(api, {
        max_attendees: 5,
        name: "Stored Show",
      });
      const imgA = (await uploadImage(api, "Pic A")).id;
      const imgB = (await uploadImage(api, "Pic B")).id;
      await api.put(`/api/admin/images/${imgA}`, {
        items: [{ item_id: listing.id, item_type: "listing" }],
      });
      await api.put(`/api/admin/images/${imgB}`, {
        items: [{ item_id: listing.id, item_type: "listing" }],
      });

      await withStorageDisabled(async () => {
        expectApiError(
          await api.put(`/api/admin/images/${imgA}`, { alt_text: "Blocked" }),
          400,
          "File storage is not configured.",
        );

        const reorder = await app.postRaw(
          `/admin/listing/${listing.id}/images/${imgB}/move-before`,
          { anchor: String(imgA), csrfToken: csrf },
        );
        expect(reorder.status).toBe(404);

        const headerDelete = await followed(
          app,
          await app.postRaw("/admin/settings/header-image/delete", {
            csrfToken: csrf,
          }),
        );
        expect(headerDelete.html).toContain("Image storage is not configured");

        const attachmentDelete = await followed(
          app,
          await app.postRaw(`/admin/listing/${listing.id}/attachment/delete`, {
            csrfToken: csrf,
          }),
        );
        expect(attachmentDelete.html).toContain(
          "File storage is not configured",
        );
      });
    });

    it("reflects live host-capability environment flips without stale feature caching", async () => {
      const { app } = await openBareApiShop();
      expect((await app.get("/admin/builder")).status).toBe(404);
      {
        using _builder = withEnv({ CAN_BUILD_SITES: "true" });
        expect((await app.get("/admin/builder")).status).toBe(200);
      }
      expect((await app.get("/admin/builder")).status).toBe(404);
    });
  },
);
