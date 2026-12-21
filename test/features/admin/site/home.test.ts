import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectRedirectWithFlash,
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions/redirect.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, adminGet, testCookie } from "#test-utils/session.ts";

describeWithEnv("server (admin site home)", { db: true }, () => {
  describe("GET /admin/site", () => {
    it("shows homepage editor when authenticated", async () => {
      const response = await adminGet("/admin/site");
      await expectHtmlResponse(
        response,
        200,
        "Home page",
        "websiteTitle",
        "homepageText",
        "Formatting help",
      );
    });

    it("displays existing values", async () => {
      await settings.update.websiteTitle("My Listings");
      await settings.update.homepageText("Welcome!");
      const response = await adminGet("/admin/site");
      const html = await response.text();
      expectIncludesAll(html, ["My Listings", "Welcome!"]);
    });

    it("displays success message from flash cookie", async () => {
      const cookie = await testCookie();
      const response = await awaitTestRequest(
        `/admin/site?flash=${FLASH_TEST_ID}`,
        {
          cookie: `${cookie}; ${flashCookieHeader("Homepage updated")}`,
        },
      );
      const html = await response.text();
      assertStringIncludes(html, "Homepage updated");
    });

    it("displays error message from flash cookie", async () => {
      const cookie = await testCookie();
      const response = await awaitTestRequest(
        `/admin/site?flash=${FLASH_TEST_ID}`,
        {
          cookie: `${cookie}; ${flashCookieHeader("Title is required", false)}`,
        },
      );
      const html = await response.text();
      assertStringIncludes(html, "Title is required");
    });
  });

  describe("POST /admin/site", () => {
    it("saves website title and homepage text", async () => {
      const { response } = await adminFormPost("/admin/site", {
        homepageText: "Welcome!",
        websiteTitle: "My Site",
      });
      expectRedirectWithFlash("/admin/site", "Homepage updated")(response);

      expect(settings.websiteTitle).toBe("My Site");
      expect(settings.homepageText).toBe("Welcome!");
      assertStringIncludes(
        await (await adminGet("/admin/log")).text(),
        "Homepage updated",
      );
    });

    it("saving Site content does not publish Site", async () => {
      const { response } = await adminFormPost("/admin/site", {
        homepageText: "Draft",
        websiteTitle: "Draft site",
      });
      response.body?.cancel();
      expect(settings.features.site).toBe(false);
    });

    it("clears values when empty", async () => {
      await settings.update.websiteTitle("Old Title");
      await settings.update.homepageText("Old Text");
      const { response } = await adminFormPost("/admin/site", {
        homepageText: "",
        websiteTitle: "",
      });
      expect(response.status).toBe(303);
      expect(settings.websiteTitle).toBe("");
      expect(settings.homepageText).toBe("");
    });
  });
});
