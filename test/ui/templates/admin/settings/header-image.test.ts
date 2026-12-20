import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { encryptBytes } from "#crypto/encryption.ts";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { MAX_IMAGE_SIZE } from "#shared/limits.ts";
import {
  assertAdminHtml,
  expectBrokenImageResponse,
} from "#test-utils/assertions/html.ts";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { JPEG_HEADER, PDF_BYTES } from "#test-utils/factories.ts";
import {
  withCdnProxy,
  withCdnRejecting,
  withStorageDisabled,
  withStorageEnabled,
  withStorageMock,
} from "#test-utils/mocks.ts";
import {
  mockFormRequest,
  mockMultipartRequest,
  mockRequest,
} from "#test-utils/request.ts";
import { adminGet, testCookie, testCsrfToken } from "#test-utils/session.ts";
import { makeTestPng } from "#test-utils/test-image.ts";

const HEADER_IMAGE_POST = "/admin/settings/header-image";
const HEADER_IMAGE_DELETE = "/admin/settings/header-image/delete";
const HEADER_IMAGE_FORM_REDIRECT =
  "/admin/settings/appearance?form=settings-header-image#settings-header-image";
const HEADER_IMAGE_DELETE_FORM_REDIRECT =
  "/admin/settings/appearance?form=settings-header-image-delete#settings-header-image-delete";
const PROXY_URL = "/image/abc123-def4-5678-9abc-def012345678.jpg";

/** Submit a file to the header-image upload endpoint */
const submitHeaderImage = async (
  file: { name: string; data: Uint8Array; contentType: string },
  cookie?: string,
  csrfToken?: string,
): Promise<Response> => {
  const csrf = csrfToken ?? (await testCsrfToken());
  const ck = cookie ?? (await testCookie());
  return handleRequest(
    mockMultipartRequest(HEADER_IMAGE_POST, { csrfToken: csrf }, ck, {
      fieldName: "headerImage",
      ...file,
    }),
  );
};

/** Submit a valid (real, decodable) image to the header-image upload endpoint.
 * Uploads are transcoded to WebP, so the source must be a genuine image the
 * pipeline can decode — a real PNG, not a magic-byte stub. */
const submitHeaderJpeg = async (
  filename: string,
  cookie?: string,
  csrfToken?: string,
): Promise<Response> =>
  submitHeaderImage(
    {
      contentType: "image/png",
      data: await makeTestPng(64, 48),
      name: filename,
    },
    cookie,
    csrfToken,
  );

/** Submit a POST to delete the header image */
const submitHeaderImageDelete = async (): Promise<Response> =>
  handleRequest(
    mockFormRequest(
      HEADER_IMAGE_DELETE,
      { csrfToken: await testCsrfToken() },
      await testCookie(),
    ),
  );

/** Assert a response redirects back to /admin/settings (success case) */
const expectSettingsRedirect = (response: Response): void => {
  expect(response.status).toBe(302);
  assertStringIncludes(
    response.headers.get("location") ?? "",
    "/admin/settings",
  );
};

describeWithEnv("server (header image settings)", { db: true }, () => {
  describe("GET /admin/settings (header image section)", () => {
    it("shows header image section when storage is enabled", async () => {
      await withStorageEnabled(async () => {
        const response = await adminGet("/admin/settings/appearance");
        await expectHtmlResponse(response, 200, "Header Image");
      });
    });

    it("hides header image section when storage is disabled", async () => {
      await withStorageDisabled(async () => {
        const html = await assertAdminHtml("/admin/settings/appearance");
        assert(!html.includes("Header Image"));
      });
    });

    it("shows remove button and proxy URL when header image is set", async () => {
      await withStorageEnabled(async () => {
        await settings.update.headerImageUrl("existing.jpg");
        const response = await adminGet("/admin/settings/appearance");
        const html = await expectHtmlResponse(
          response,
          200,
          "Remove Image",
          "/image/existing.jpg",
        );
        expectIncludesAll(html, [
          'class="listing-image-preview"',
          'action="/admin/settings/header-image/delete"',
          'id="settings-header-image-delete"',
        ]);
      });
    });

    it("shows upload button when no header image exists", async () => {
      await withStorageEnabled(async () => {
        const response = await adminGet("/admin/settings/appearance");
        const html = await expectHtmlResponse(response, 200, "Upload Image");
        expectIncludesAll(html, [
          'action="/admin/settings/header-image"',
          'enctype="multipart/form-data"',
          'name="headerImage"',
          'type="file"',
        ]);
      });
    });

    it("advertises only image formats the server accepts", async () => {
      await withStorageEnabled(async () => {
        const html = await assertAdminHtml("/admin/settings/appearance");
        expectIncludesAll(html, [
          "JPEG, PNG, or WebP",
          'accept="image/jpeg,image/png,image/webp"',
        ]);
        assert(!html.includes("GIF"));
      });
    });

    it("renders the iframe hint as inline code, not escaped markup", async () => {
      await withStorageEnabled(async () => {
        const html = await assertAdminHtml("/admin/settings/appearance");
        assertStringIncludes(html, "<code>?iframe=true</code>");
        assert(!html.includes("&lt;code&gt;"));
      });
    });
  });

  describe("POST /admin/settings/header-image", () => {
    it("stores uploaded header image URL with .jpg extension", async () => {
      await withStorageMock(async () => {
        const response = await submitHeaderJpeg("logo.jpg");
        expectSettingsRedirect(response);
        // Every upload is transcoded to WebP regardless of source format.
        expect(settings.headerImageUrl).toMatch(/\.webp$/);
      });
    });

    it("rejects non-image MIME type", async () => {
      await withStorageMock(async () => {
        const response = await submitHeaderImage({
          contentType: "application/pdf",
          data: PDF_BYTES,
          name: "doc.pdf",
        });
        await expectFlashRedirect(
          HEADER_IMAGE_FORM_REDIRECT,
          expect.stringContaining("JPEG, PNG, or WebP"),
          false,
        )(response);
      });
    });

    it("rejects oversized image", async () => {
      const oversized = new Uint8Array(MAX_IMAGE_SIZE + 1);
      oversized.set(JPEG_HEADER);

      await withStorageMock(async () => {
        const response = await submitHeaderImage({
          contentType: "image/jpeg",
          data: oversized,
          name: "big.jpg",
        });
        await expectFlashRedirect(
          HEADER_IMAGE_FORM_REDIRECT,
          expect.stringContaining("32MB"),
          false,
        )(response);
      });
    });

    it("rejects request with no file attached", async () => {
      await withStorageEnabled(async () => {
        const request = mockMultipartRequest(
          HEADER_IMAGE_POST,
          { csrfToken: await testCsrfToken() },
          await testCookie(),
        );
        const response = await handleRequest(request);
        await expectFlashRedirect(
          HEADER_IMAGE_FORM_REDIRECT,
          expect.stringContaining("No image file provided"),
          false,
        )(response);
      });
    });

    it("reports error when storage is not configured", async () => {
      await withStorageDisabled(async () => {
        const response = await submitHeaderJpeg("logo.jpg");
        // Cookie-only: with storage disabled the upload form is hidden, so the
        // settings page the error redirects to has no field to render it under.
        expectRedirectWithFlash(
          HEADER_IMAGE_FORM_REDIRECT,
          expect.stringContaining("Image storage is not configured"),
          false,
        )(response);
      });
    });

    it("deletes old header image when uploading a new one", async () => {
      await settings.update.headerImageUrl("old-header.jpg");

      await withStorageMock(async (fetchCalls) => {
        const response = await submitHeaderJpeg("new-logo.jpg");
        expectSettingsRedirect(response);

        const deleteCall = fetchCalls.find((url) =>
          url.includes("old-header.jpg"),
        );
        expect(deleteCall).not.toBe(undefined);
        expect(settings.headerImageUrl).not.toBe("old-header.jpg");
      });
    });

    it("reports error when CDN upload fails", async () => {
      await withCdnRejecting(new Error("CDN unreachable"), async () => {
        const response = await submitHeaderJpeg("logo.jpg");
        await expectFlashRedirect(
          HEADER_IMAGE_FORM_REDIRECT,
          "Header image upload failed",
          false,
        )(response);
      });
    });

    it("rejects bytes whose magic number does not match declared type", async () => {
      await withStorageMock(async () => {
        const response = await submitHeaderImage({
          contentType: "image/jpeg",
          data: new Uint8Array([0x00, 0x00, 0x00, 0x00]),
          name: "fake.jpg",
        });
        await expectFlashRedirect(
          HEADER_IMAGE_FORM_REDIRECT,
          expect.stringContaining("valid image"),
          false,
        )(response);
      });
    });
  });

  describe("POST /admin/settings/header-image/delete", () => {
    it("clears the stored header image URL and flashes the upload form", async () => {
      await settings.update.headerImageUrl("to-delete.jpg");

      await withStorageMock(async () => {
        const response = await submitHeaderImageDelete();
        await expectFlashRedirect(
          HEADER_IMAGE_FORM_REDIRECT,
          "Header image removed",
        )(response);
        expect(settings.headerImageUrl).toBe("");
      });
    });

    it("refuses deletion when storage is disabled", async () => {
      await settings.update.headerImageUrl("stored.jpg");

      await withStorageDisabled(async () => {
        const response = await submitHeaderImageDelete();
        await expectFlashRedirect(
          HEADER_IMAGE_FORM_REDIRECT,
          "Image storage is not configured",
          false,
        )(response);
        expect(settings.headerImageUrl).toBe("stored.jpg");
      });
    });

    it("reports error when there is no header image to remove", async () => {
      await withStorageEnabled(async () => {
        const response = await submitHeaderImageDelete();
        await expectFlashRedirect(
          HEADER_IMAGE_FORM_REDIRECT,
          expect.stringContaining("No header image to remove"),
          false,
        )(response);
      });
    });

    it("keeps DB record when CDN delete fails", async () => {
      await settings.update.headerImageUrl("failing.jpg");

      await withCdnRejecting(new Error("CDN unreachable"), async () => {
        const response = await submitHeaderImageDelete();
        await expectFlashRedirect(
          HEADER_IMAGE_DELETE_FORM_REDIRECT,
          "Header image removal failed",
          false,
        )(response);
        expect(settings.headerImageUrl).toBe("failing.jpg");
      });
    });
  });

  describe("GET /image/:filename (header image proxy)", () => {
    it("streams decrypted bytes with immutable cache headers", async () => {
      const encrypted = await encryptBytes(JPEG_HEADER);

      await withCdnProxy(
        () => new Response(encrypted.buffer as BodyInit),
        async () => {
          const response = await handleRequest(mockRequest(PROXY_URL));
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("image/jpeg");
          assertStringIncludes(
            response.headers.get("cache-control") ?? "",
            "immutable",
          );
          expect(new Uint8Array(await response.arrayBuffer())).toEqual(
            JPEG_HEADER,
          );
        },
      );
    });

    it("returns 404 when storage is disabled", async () => {
      await withStorageDisabled(async () => {
        const response = await handleRequest(mockRequest(PROXY_URL));
        expect(response.status).toBe(404);
      });
    });

    it("serves the uncached red pixel when CDN reports the object missing", async () => {
      await withCdnProxy(
        () => new Response(null, { status: 404 }),
        async () => {
          await expectBrokenImageResponse(
            await handleRequest(mockRequest(PROXY_URL)),
          );
        },
      );
    });
  });
});
