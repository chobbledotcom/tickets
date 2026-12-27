import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { appendImageToItem, getImageUsesForImage } from "#db/images.ts";
import { records } from "#db/record-table.ts";
import { t } from "#i18n";
import { handleRequest } from "#routes";
import { signCsrfToken } from "#shared/csrf.ts";
import {
  adminGet,
  formRequest,
  imageNamesForItem,
  makeImage,
  postImageUpload,
} from "#test-utils/admin-images.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestNewsPost } from "#test-utils/db-helpers/misc.ts";
import { withStorageMock } from "#test-utils/mocks.ts";
import { mockRequest } from "#test-utils/request.ts";
import {
  createTestManagerSession,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";
import { featureSetting, useSetting } from "#test-utils/settings.ts";

describeWithEnv("admin news image routes", { db: true, storage: "cdn" }, () => {
  useSetting(featureSetting("site"));
  describe("POST /admin/site/news/:id/images", () => {
    it("sets an ordered image collection on a post from existing images", async () => {
      const post = await createTestNewsPost("Illustrated post");
      const first = await makeImage("First news image");
      const second = await makeImage("Second news image");
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();

      const response = await handleRequest(
        formRequest(
          `/admin/site/news/${post.id}/images`,
          [
            ["csrfToken", csrfToken],
            ["imageIds", String(second.id)],
            ["imageIds", String(first.id)],
          ],
          cookie,
        ),
      );

      await expectFlashRedirect(
        `/admin/site/news/${post.id}/images`,
        "Images updated",
        true,
        cookie,
      )(response);
      expect(await imageNamesForItem("news", post.id)).toEqual([
        "Second news image",
        "First news image",
      ]);
    });

    it("404s for a missing post id", async () => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();
      const response = await handleRequest(
        formRequest(
          "/admin/site/news/9999/images",
          [["csrfToken", csrfToken]],
          cookie,
        ),
      );
      expect(response.status).toBe(404);
    });
  });

  describe("POST /admin/site/news/:id/images/upload", () => {
    it("uploads a new image and appends it to the post", async () => {
      const post = await createTestNewsPost("Upload post");
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();

      await withStorageMock(async () => {
        const response = await postImageUpload(
          `/admin/site/news/${post.id}/images/upload`,
          cookie,
          csrfToken,
          "Fresh news image",
        );
        await expectFlashRedirect(
          `/admin/site/news/${post.id}/images`,
          "Image uploaded",
          true,
          cookie,
        )(response);
      });
      expect(await imageNamesForItem("news", post.id)).toEqual([
        "Fresh news image",
      ]);
    });
  });

  describe("image library integration", () => {
    const NEWS_GATED =
      "This image is used by public site content — only site editors can manage it.";

    it("a manager sees no news targets and cannot edit a news-linked image", async () => {
      const post = await createTestNewsPost("Manager-proof post");
      const image = await makeImage("Managed image");
      await appendImageToItem(image.id, { id: post.id, kind: "news" });
      const managerCookie = await createTestManagerSession();

      // The edit page offers no news checkboxes to a manager (Site-gated).
      const pageResponse = await handleRequest(
        mockRequest(`/admin/images/${image.id}/edit`, {
          headers: { cookie: managerCookie },
        }),
      );
      const html = await expectHtmlResponse(pageResponse, 200);
      assert(!html.includes(`value="news:${post.id}"`));

      // A manager's save is blocked outright — its name/alt_text show on the
      // public news card, so metadata and links both stay put.
      const saveResponse = await handleRequest(
        formRequest(
          `/admin/images/${image.id}/edit`,
          [
            ["csrfToken", await signCsrfToken()],
            ["name", "Renamed by manager"],
            ["altText", "changed alt"],
            ["imageItems", "news:9999"],
          ],
          managerCookie,
        ),
      );
      await expectFlashRedirect(
        `/admin/images/${image.id}/edit`,
        NEWS_GATED,
        false,
        managerCookie,
      )(saveResponse);
      // Metadata unchanged and the news use survives.
      expect((await records.images.find(image.id))?.name).toBe("Managed image");
      expect(await getImageUsesForImage(image.id)).toEqual([
        {
          imageId: image.id,
          itemId: post.id,
          itemType: "news",
          sortOrder: 0,
        },
      ]);
    });

    it("a manager can edit a news-free image, and a smuggled news target is refused", async () => {
      const post = await createTestNewsPost("Off-limits post");
      const image = await makeImage("Free image");
      const managerCookie = await createTestManagerSession();

      const refused = await handleRequest(
        formRequest(
          `/admin/images/${image.id}/edit`,
          [
            ["csrfToken", await signCsrfToken()],
            ["name", "Renamed freely"],
            ["altText", "new alt"],
            ["imageItems", `news:${post.id}`],
          ],
          managerCookie,
        ),
      );
      await expectFlashRedirect(
        `/admin/images/${image.id}/edit`,
        t("images.news_target_gated"),
        false,
        managerCookie,
      )(refused);
      expect((await records.images.find(image.id))?.name).toBe("Free image");
      expect(await imageNamesForItem("news", post.id)).toEqual([]);

      // Without the news target, the edit succeeds.
      const allowed = await handleRequest(
        formRequest(
          `/admin/images/${image.id}/edit`,
          [
            ["csrfToken", await signCsrfToken()],
            ["name", "Renamed freely"],
            ["altText", "new alt"],
          ],
          managerCookie,
        ),
      );
      await expectFlashRedirect(
        "/admin/images",
        "Image updated",
        true,
        managerCookie,
      )(allowed);
      expect((await records.images.find(image.id))?.name).toBe(
        "Renamed freely",
      );
    });

    it("a manager cannot delete an image that a news post uses", async () => {
      const post = await createTestNewsPost("Guarded post");
      const image = await makeImage("News-linked image");
      await appendImageToItem(image.id, { id: post.id, kind: "news" });
      const managerCookie = await createTestManagerSession();

      const response = await handleRequest(
        formRequest(
          `/admin/images/${image.id}/delete`,
          [
            ["csrfToken", await signCsrfToken()],
            ["confirmIdentifier", "News-linked image"],
          ],
          managerCookie,
        ),
      );
      // Blocked with an error flash; the image and its news use both survive.
      await expectFlashRedirect(
        `/admin/images/${image.id}/delete`,
        NEWS_GATED,
        false,
        managerCookie,
      )(response);
      expect(await imageNamesForItem("news", post.id)).toEqual([
        "News-linked image",
      ]);
    });

    it("the image edit page offers news posts as link targets", async () => {
      const post = await createTestNewsPost("Linkable post");
      const image = await makeImage("Library image");
      const html = await expectHtmlResponse(
        await adminGet(`/admin/images/${image.id}/edit`),
        200,
      );
      expectIncludesAll(html, [
        `value="news:${post.id}"`,
        "<h2>Linked items</h2>",
        "<legend>News</legend>",
        "Linkable post",
      ]);
    });

    it("saving the image edit form links it to a news post", async () => {
      const post = await createTestNewsPost("Target post");
      const image = await makeImage("Attach me");
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();

      const response = await handleRequest(
        formRequest(
          `/admin/images/${image.id}/edit`,
          [
            ["csrfToken", csrfToken],
            ["name", "Attach me"],
            ["altText", "alt"],
            ["imageItems", `news:${post.id}`],
          ],
          cookie,
        ),
      );

      assertArrayIncludes([302, 303], [response.status]);
      expect(await getImageUsesForImage(image.id)).toEqual([
        {
          imageId: image.id,
          itemId: post.id,
          itemType: "news",
          sortOrder: 0,
        },
      ]);
    });
  });
});
