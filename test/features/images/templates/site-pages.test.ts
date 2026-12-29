import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { appendImageToItem, getImageUsesForImage } from "#db/images.ts";
import { records } from "#db/record-table.ts";
import { handleRequest } from "#routes";
import { signCsrfToken } from "#shared/csrf.ts";
import {
  formRequest,
  imageNamesForItem,
  makeImage,
  postImageUpload,
} from "#test-utils/admin-images.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestSitePage } from "#test-utils/db-helpers/misc.ts";
import { withStorageMock } from "#test-utils/mocks.ts";
import { mockRequest } from "#test-utils/request.ts";
import {
  createTestManagerSession,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";
import { featureSetting, useSetting } from "#test-utils/settings.ts";

const makePage = (name: string, slug: string) =>
  createTestSitePage(slug, { name });

describeWithEnv(
  "admin site-page image routes",
  { db: true, storage: "cdn" },
  () => {
    useSetting(featureSetting("site"));
    describe("POST /admin/site/pages/:id/images", () => {
      it("sets an ordered image collection on a page and bounces to the images tab", async () => {
        const page = await makePage("Illustrated page", "illus");
        const first = await makeImage("First page image");
        const second = await makeImage("Second page image");
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();

        const response = await handleRequest(
          formRequest(
            `/admin/site/pages/${page.id}/images`,
            [
              ["csrfToken", csrfToken],
              ["imageIds", String(second.id)],
              ["imageIds", String(first.id)],
            ],
            cookie,
          ),
        );

        await expectFlashRedirect(
          `/admin/site/pages/${page.id}/images`,
          "Images updated",
          true,
          cookie,
        )(response);
        expect(await imageNamesForItem("page", page.id)).toEqual([
          "Second page image",
          "First page image",
        ]);
      });

      it("404s for a missing page id", async () => {
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();
        const response = await handleRequest(
          formRequest(
            "/admin/site/pages/9999/images",
            [["csrfToken", csrfToken]],
            cookie,
          ),
        );
        expect(response.status).toBe(404);
      });
    });

    describe("POST /admin/site/pages/:id/images/upload", () => {
      it("uploads a new image and appends it to the page", async () => {
        const page = await makePage("Upload page", "uploadp");
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();

        await withStorageMock(async () => {
          const response = await postImageUpload(
            `/admin/site/pages/${page.id}/images/upload`,
            cookie,
            csrfToken,
            "Fresh page image",
          );
          await expectFlashRedirect(
            `/admin/site/pages/${page.id}/images`,
            "Image uploaded",
            true,
            cookie,
          )(response);
        });
        expect(await imageNamesForItem("page", page.id)).toEqual([
          "Fresh page image",
        ]);
      });
    });

    describe("the images tab", () => {
      it("renders the shared image panel for the page", async () => {
        const page = await makePage("Panel page", "panelp");
        const cookie = await testCookie();
        const html = await expectHtmlResponse(
          await handleRequest(
            mockRequest(`/admin/site/pages/${page.id}/images`, {
              headers: { cookie },
            }),
          ),
          200,
        );
        // The panel's set form posts back to the images route.
        assertStringIncludes(
          html,
          `action="/admin/site/pages/${page.id}/images"`,
        );
      });
    });

    describe("image library integration", () => {
      const GATED =
        "This image is used by public site content — only site editors can manage it.";

      it("a site editor sees a page target and can link an image to it", async () => {
        const page = await makePage("Linkable page", "linkp");
        const image = await makeImage("Site image");
        const cookie = await testCookie();

        // The edit page offers the page as a checkbox to a Site role.
        const html = await expectHtmlResponse(
          await handleRequest(
            mockRequest(`/admin/images/${image.id}/edit`, {
              headers: { cookie },
            }),
          ),
          200,
        );
        assertStringIncludes(html, `value="page:${page.id}"`);

        // Saving with the page target linked persists it.
        const response = await handleRequest(
          formRequest(
            `/admin/images/${image.id}/edit`,
            [
              ["csrfToken", await signCsrfToken()],
              ["name", "Site image"],
              ["altText", ""],
              ["imageItems", `page:${page.id}`],
            ],
            cookie,
          ),
        );
        await expectFlashRedirect(
          "/admin/images",
          "Image updated",
          true,
          cookie,
        )(response);
        expect(await imageNamesForItem("page", page.id)).toEqual([
          "Site image",
        ]);
      });

      it("a manager sees no page targets and cannot edit a page-linked image", async () => {
        const page = await makePage("Guarded page", "guardp");
        const image = await makeImage("Guarded image");
        await appendImageToItem(image.id, {
          id: page.id,
          kind: "page",
        });
        const managerCookie = await createTestManagerSession();

        const html = await expectHtmlResponse(
          await handleRequest(
            mockRequest(`/admin/images/${image.id}/edit`, {
              headers: { cookie: managerCookie },
            }),
          ),
          200,
        );
        assert(!html.includes(`value="page:${page.id}"`));

        const saveResponse = await handleRequest(
          formRequest(
            `/admin/images/${image.id}/edit`,
            [
              ["csrfToken", await signCsrfToken()],
              ["name", "Renamed by manager"],
              ["imageItems", "page:9999"],
            ],
            managerCookie,
          ),
        );
        await expectFlashRedirect(
          `/admin/images/${image.id}/edit`,
          GATED,
          false,
          managerCookie,
        )(saveResponse);
        // Metadata unchanged and the page use survives.
        expect((await records.images.find(image.id))?.name).toBe(
          "Guarded image",
        );
        expect(await getImageUsesForImage(image.id)).toEqual([
          {
            imageId: image.id,
            itemId: page.id,
            itemType: "page",
            sortOrder: 0,
          },
        ]);
      });
    });
  },
);
