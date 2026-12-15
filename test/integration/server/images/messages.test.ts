import { assert } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import {
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions/redirect.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockRequest } from "#test-utils/request.ts";
import { setupListingAndLogin, testCookie } from "#test-utils/session.ts";

describeWithEnv(
  "server images > error messages",
  {
    db: true,
    env: {
      STORAGE_ZONE_KEY: "testkey",
      STORAGE_ZONE_NAME: "testzone",
    },
  },
  () => {
    describe("image error messages in rendered pages", () => {
      it("displays image error on admin dashboard", async () => {
        const cookie = await testCookie();
        const response = await handleRequest(
          mockRequest(`/admin?flash=${FLASH_TEST_ID}`, {
            headers: {
              cookie: `${cookie}; ${flashCookieHeader(
                "Image exceeds the 256KB size limit",
                false,
              )}`,
            },
          }),
        );
        await expectHtmlResponse(
          response,
          200,
          "Image exceeds the 256KB size limit",
        );
      });

      it("displays image error on listing detail page", async () => {
        const { listing, cookie } = await setupListingAndLogin();

        const response = await handleRequest(
          mockRequest(`/admin/listing/${listing.id}?flash=${FLASH_TEST_ID}`, {
            headers: {
              cookie: `${cookie}; ${flashCookieHeader(
                "Image must be a JPEG, PNG, GIF, or WebP file",
                false,
              )}`,
            },
          }),
        );
        await expectHtmlResponse(
          response,
          200,
          "Image must be a JPEG, PNG, GIF, or WebP file",
        );
      });

      it("does not display image error when flash cookie is absent", async () => {
        const { listing, cookie } = await setupListingAndLogin();

        const response = await handleRequest(
          mockRequest(`/admin/listing/${listing.id}`, { headers: { cookie } }),
        );
        const html = await response.text();
        assert(!html.includes("image was not uploaded"));
      });
    });
  },
);
