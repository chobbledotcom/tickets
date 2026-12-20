import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { encryptBytes } from "#crypto/encryption.ts";
import { handleRequest } from "#routes";
import { BROKEN_IMAGE_FILENAME } from "#shared/images/broken.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { expectBrokenImageResponse } from "#test-utils/assertions/html.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { JPEG_HEADER } from "#test-utils/factories.ts";
import {
  withCdnProxy,
  withExpectedError,
  withStorageDisabled,
} from "#test-utils/mocks.ts";
import { mockRequest } from "#test-utils/request.ts";

/** Reusable proxy route test path */
const PROXY_PATH = "/image/abc123-def4-5678-9abc-def012345678";

/** Request the image proxy route */
const proxyRequest = (ext = "jpg"): Promise<Response> =>
  handleRequest(mockRequest(`${PROXY_PATH}.${ext}`));

describeWithEnv(
  "server images > proxy",
  {
    db: true,
    env: {
      STORAGE_ZONE_KEY: "testkey",
      STORAGE_ZONE_NAME: "testzone",
    },
  },
  () => {
    describe("GET /image/:filename (proxy route)", () => {
      const errors = setupErrorSpy();

      it("serves decrypted image with correct content type", async () => {
        const imageData = JPEG_HEADER;
        const encrypted = await encryptBytes(imageData);

        await withCdnProxy(
          () => new Response(new Uint8Array(encrypted), { status: 200 }),
          async () => {
            const response = await proxyRequest();
            expect(response.status).toBe(200);
            expect(response.headers.get("content-type")).toBe("image/jpeg");
            const cacheControl = response.headers.get("cache-control") ?? "";
            assertStringIncludes(cacheControl, "immutable");
            const body = new Uint8Array(await response.arrayBuffer());
            expect(body).toEqual(imageData);
          },
        );
      });

      it("serves the red pixel and reports when the file is missing from storage", async () => {
        await withCdnProxy(
          () => new Response("Not Found", { status: 404 }),
          async () => {
            await expectBrokenImageResponse(await proxyRequest());
            assertStringIncludes(errors.lastMessage() ?? "", "E_IMAGE_BROKEN");
            assertStringIncludes(
              errors.lastMessage() ?? "",
              "abc123-def4-5678-9abc-def012345678.jpg is missing from storage",
            );
          },
        );
      });

      it("serves the red pixel and reports when the stored file will not decrypt", async () => {
        await withCdnProxy(
          () => new Response("not encrypted bytes", { status: 200 }),
          async () => {
            await expectBrokenImageResponse(await proxyRequest());
            assertStringIncludes(errors.lastMessage() ?? "", "E_IMAGE_BROKEN");
            assertStringIncludes(
              errors.lastMessage() ?? "",
              "abc123-def4-5678-9abc-def012345678.jpg could not be decrypted",
            );
          },
        );
      });

      it("serves the red pixel for the broken-image marker path", async () => {
        const response = await handleRequest(
          mockRequest(`/image/${BROKEN_IMAGE_FILENAME}`),
        );
        await expectBrokenImageResponse(response);
        // The marker is a fallback, not a broken record in itself.
        expect(errors.calls.length).toBe(0);
      });

      it("reports a storage refusal as 502 without a client challenge", async () => {
        await withCdnProxy(
          () => new Response("Unauthorized", { status: 401 }),
          async () => {
            await withExpectedError(async () => {
              const response = await proxyRequest();
              expect(response.headers.get("www-authenticate")).toBeNull();
              expect(response.headers.get("retry-after")).toBeNull();
              await expectHtmlResponse(response, 502, "Temporary error");
            });
          },
        );
      });

      it("returns 404 for unknown extension", async () => {
        expect((await proxyRequest("bmp")).status).toBe(404);
      });

      describeWithEnv(
        "when storage is not enabled",
        { env: { STORAGE_ZONE_KEY: undefined, STORAGE_ZONE_NAME: undefined } },
        () => {
          it("returns 404", async () => {
            await withStorageDisabled(async () => {
              expect((await proxyRequest()).status).toBe(404);
            });
          });

          it("still serves the red pixel for the broken-image marker", async () => {
            await withStorageDisabled(async () => {
              await expectBrokenImageResponse(
                await handleRequest(
                  mockRequest(`/image/${BROKEN_IMAGE_FILENAME}`),
                ),
              );
            });
          });
        },
      );

      it("lists GET for a HEAD request without a response body", async () => {
        const response = await handleRequest(
          mockRequest(`${PROXY_PATH}.jpg`, { method: "HEAD" }),
        );
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET");
        expect(response.body).toBeNull();
      });

      it("refuses a POST before the body read", async () => {
        const response = await handleRequest(
          new Request(`http://localhost${PROXY_PATH}.jpg`, {
            body: "test",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              host: "localhost",
            },
            method: "POST",
          }),
        );
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET");
        expect(await response.text()).toBe("");
        expect(errors.calls.length).toBe(0);
      });

      it("returns 404 for filename without extension", async () => {
        const response = await handleRequest(
          mockRequest("/image/abcdef123456"),
        );
        expect(response.status).toBe(404);
      });
    });

    it("never serves an id-addressed image route", async () => {
      // The image library is not enumerable: an id path is just an unknown
      // filename, whatever ids exist.
      const image = await makeImage("Hero");
      const known = await handleRequest(mockRequest(`/image/id/${image.id}`));
      expect(known.status).toBe(404);
      const unknown = await handleRequest(mockRequest("/image/id/424242"));
      expect(unknown.status).toBe(404);
    });
  },
);
