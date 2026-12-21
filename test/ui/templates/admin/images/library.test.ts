import {
  assert,
  assertArrayIncludes,
  assertExists,
  assertStringIncludes,
} from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import { getAllImages } from "#db/images.ts";
import { sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import { BROKEN_IMAGE_FILENAME } from "#shared/images/broken.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import {
  adminGet,
  imageUploadRequest,
  insertBrokenImage,
  makeImage,
  postImageUpload,
} from "#test-utils/admin-images.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  withBunnyStorageStub,
  withCdnRejecting,
  withExpectedError,
  withStorageDisabled,
  withStorageMock,
} from "#test-utils/mocks.ts";
import { mockMultipartRequest } from "#test-utils/request.ts";
import { testCookie, testCsrfToken } from "#test-utils/session.ts";
import { PNG_SIGNATURE } from "#test-utils/test-image.ts";

describeWithEnv(
  "admin image library routes",
  { db: true, storage: "cdn" },
  () => {
    describe("GET /admin/images", () => {
      it("renders the empty state and image table", async () => {
        await expectHtmlResponse(
          await adminGet("/admin/images"),
          200,
          "No images yet.",
          // The create affordance now lives in the Images section sub-nav.
          'href="/admin/images/new"',
        );

        await makeImage("Hero");
        await expectHtmlResponse(
          await adminGet("/admin/images"),
          200,
          "Hero",
          'href="/admin/images/',
          "/image/hero-thumb.webp",
        );
      });

      it("orders the table and the editor dropdown by name, then by upload date", async () => {
        const sunset = await makeImage("Sunset");
        const firstAlpine = await makeImage("Alpine");
        const secondAlpine = await makeImage("Alpine");
        const meadow = await makeImage("Meadow");
        // The library order: name A to Z, and the older upload first on a tie.
        const libraryOrder = [firstAlpine, secondAlpine, meadow, sunset];

        const html = await (await adminGet("/admin/images")).text();
        // Each image name links to that image's edit page, in table order.
        const shown = [
          ...html.matchAll(/href="\/admin\/images\/(\d+)\/edit"/g),
        ].map((match) => Number(match[1]));
        expect(shown).toEqual(libraryOrder.map((image) => image.id));

        // The editor's image dialog offers the same order, with each
        // image's thumbnail URL for the dialog's grid and its full URL for
        // the rich editor's rendering.
        const options = await (await adminGet("/admin/images/options")).json();
        expect(options).toEqual({
          images: libraryOrder.map(({ id, name, filename, filenameThumb }) => ({
            full: `/image/${filename}`,
            id,
            name,
            thumb: `/image/${filenameThumb}`,
          })),
        });
      });

      it("renders the red-pixel marker for an image whose filenames are broken", async () => {
        await insertBrokenImage({ name: "Broken library image" });

        await expectHtmlResponse(
          await adminGet("/admin/images"),
          200,
          "Broken library image",
          `/image/${BROKEN_IMAGE_FILENAME}`,
        );
      });

      it("shows only the storage-disabled state when storage is off", async () => {
        await makeImage("Hidden while disabled");

        await withStorageDisabled(async () => {
          await expectHtmlResponse(
            await adminGet("/admin/images"),
            200,
            "File storage is not configured.",
          );
          const html = await (await adminGet("/admin/images")).text();
          assert(!html.includes("Hidden while disabled"));
          assert(!html.includes("Add Image"));
        });
      });
    });

    describe("GET /admin/images/new", () => {
      it("renders the upload form", async () => {
        await expectHtmlResponse(
          await adminGet("/admin/images/new"),
          200,
          "Create image",
          'name="name"',
          'name="image"',
          'enctype="multipart/form-data"',
        );
      });

      it("shows the storage error instead of an upload form", async () => {
        await withStorageDisabled(async () => {
          const response = await adminGet("/admin/images/new");
          await expectFormError(
            response,
            "File storage is not configured.",
            503,
          );
        });
      });
    });

    describe("POST /admin/images", () => {
      it("rejects direct uploads when storage is disabled", async () => {
        await withStorageDisabled(async () => {
          const response = await handleRequest(
            await imageUploadRequest(
              "/admin/images",
              await testCookie(),
              await testCsrfToken(),
              "Disabled upload",
            ),
          );
          await expectFormError(
            response,
            "File storage is not configured.",
            503,
          );
        });
        expect(await getAllImages()).toEqual([]);
      });

      it("rejects missing metadata before storage upload", async () => {
        const response = await handleRequest(
          mockMultipartRequest(
            "/admin/images",
            { altText: "", csrfToken: await testCsrfToken(), name: "" },
            await testCookie(),
          ),
        );

        await expectFormError(response, "Image name is required");
        expect(await getAllImages()).toEqual([]);
      });

      it("rejects missing file before storage upload", async () => {
        const response = await handleRequest(
          mockMultipartRequest(
            "/admin/images",
            {
              altText: "Missing file alt",
              csrfToken: await testCsrfToken(),
              name: "Missing file",
            },
            await testCookie(),
          ),
        );

        await expectFormError(response, "Choose an image file to upload");
        expect(await getAllImages()).toEqual([]);
      });

      it("refuses a truncated PNG on the upload form", async () => {
        const response = await handleRequest(
          mockMultipartRequest(
            "/admin/images",
            { csrfToken: await testCsrfToken(), name: "Truncated" },
            await testCookie(),
            {
              contentType: "image/png",
              data: PNG_SIGNATURE,
              fieldName: "image",
              name: "truncated.png",
            },
          ),
        );
        await expectFormError(response, "valid image", 422);
        expect(await getAllImages()).toEqual([]);
      });

      it("rejects uploads when storage fails", async () => {
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();

        await withExpectedError(async () => {
          await withCdnRejecting(new Error("upload down"), async () => {
            const response = await postImageUpload(
              "/admin/images",
              cookie,
              csrfToken,
              "Failed upload",
            );
            const html = await expectFormError(
              response,
              "Image upload failed",
              502,
            );
            expect(html).not.toContain("upload down");
          });
        });
        expect(await getAllImages()).toEqual([]);
      });

      it("cleans up uploaded files when the image record cannot be created", async () => {
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();

        await getDb().execute(sql`DROP TABLE images`);
        await withBunnyStorageStub(
          () => new Response(null, { status: 201 }),
          async () => {
            await withExpectedError(async () => {
              const response = await postImageUpload(
                "/admin/images",
                cookie,
                csrfToken,
                "Unstored upload",
              );
              expect(response.status).toBe(503);
            });
          },
        );
      });

      it("uploads a new image record and redirects to its edit page", async () => {
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();

        await withStorageMock(async () => {
          const response = await postImageUpload(
            "/admin/images",
            cookie,
            csrfToken,
            "New library image",
          );
          const location = response.headers.get("location") ?? "";
          const path = new URL(location, "http://localhost").pathname;
          expect(path).toMatch(/^\/admin\/images\/\d+\/edit$/);
          await expectFlashRedirect(
            path,
            "Image created",
            true,
            cookie,
          )(response);
        });

        const [image] = await getAllImages();
        expect(image?.name).toBe("New library image");
        expect(image?.altText).toBe("Alt New library image");
        expect(image?.filename).toMatch(/\.webp$/);
        expect(image?.filenameThumb).toMatch(/\.webp$/);
        const messages = (await getAllActivityLog()).map(
          (entry) => entry.message,
        );
        assertArrayIncludes(messages, ["Image 'New library image' uploaded"]);
      });
    });

    describe("GET /admin/images/options (editor image dialog list)", () => {
      it("lists every image as id, name, thumb, and full address in name order", async () => {
        await makeImage("Zebra");
        await makeImage("Alpha");
        const response = await adminGet("/admin/images/options");
        expect(response.status).toBe(200);
        const contentType = response.headers.get("content-type");
        assertExists(contentType);
        assertStringIncludes(contentType, "application/json");
        const body = await response.json();
        expect(body).toEqual({
          images: [
            {
              full: "/image/alpha.webp",
              id: await idOf("Alpha"),
              name: "Alpha",
              thumb: "/image/alpha-thumb.webp",
            },
            {
              full: "/image/zebra.webp",
              id: await idOf("Zebra"),
              name: "Zebra",
              thumb: "/image/zebra-thumb.webp",
            },
          ],
        });
      });

      const idOf = async (name: string): Promise<number> => {
        const all = await getAllImages();
        return all.find((image) => image.name === name)!.id;
      };

      it("serves an empty list when storage is disabled", async () => {
        await makeImage("Hero");
        const response = await withStorageDisabled(() =>
          adminGet("/admin/images/options"),
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ images: [] });
      });
    });
  },
);
