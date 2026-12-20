import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectRedirectWithFlash,
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
  inputNamed,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, adminGet, testCookie } from "#test-utils/session.ts";
import { disableFeature, useFeatures } from "#test-utils/settings.ts";

describeWithEnv("server (admin site home)", { db: true }, () => {
  useFeatures("site");
  describe("the site forms", () => {
    // The expected labels, hints, and names are written out here so a changed
    // form definition fails this test instead of moving the expectation along.
    it("serves the home form boxes with their labels and hints", async () => {
      const { siteHomeForm } = await import("#templates/fields/site.ts");
      const html = siteHomeForm.render();
      expectIncludesAll(html, [
        "Website title",
        `Used in browser tab titles and feeds (max ${MAX_INPUT_LENGTH} characters).`,
      ]);
      assertStringIncludes(
        inputNamed(html, "websiteTitle"),
        'autocomplete="off"',
      );
      // The id ties the label to the field; an emptied id breaks that link.
      assertStringIncludes(
        inputNamed(html, "websiteTitle"),
        'id="website_title"',
      );
      assertStringIncludes(html, "Homepage text");
      const homepage = inputNamed(html, "homepageText");
      expectIncludesAll(homepage, [
        'placeholder="Welcome to our site..."',
        // markdown: true wires the preview affordance to the textarea.
        "data-markdown-preview",
      ]);
    });

    it("serves the contact form box with its label", async () => {
      const { SITE_PAGE_FORMS } = await import("#templates/fields/site.ts");
      const html = SITE_PAGE_FORMS.contact.text.form.render();
      inputNamed(html, "contactPageText");
      assertStringIncludes(html, "Contact page text");
    });
  });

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

    it("returns 404 while Site is off and does not publish Site", async () => {
      await disableFeature("site");
      const { response } = await adminFormPost("/admin/site", {
        homepageText: "Draft",
        websiteTitle: "Draft site",
      });
      expect(response.status).toBe(404);
      response.body?.cancel();
      expect(settings.features.site).toBe(false);
      expect(settings.websiteTitle).toBe("");
    });

    it("clears values when empty", async () => {
      await settings.update.websiteTitle("Old Title");
      await settings.update.homepageText("Old Text");
      const { response } = await adminFormPost("/admin/site", {
        homepageText: "",
        websiteTitle: "",
      });
      expect(response.status).toBe(302);
      expect(settings.websiteTitle).toBe("");
      expect(settings.homepageText).toBe("");
    });

    it("rejects title exceeding max length", async () => {
      const { response } = await adminFormPost("/admin/site", {
        homepageText: "",
        websiteTitle: "x".repeat(MAX_INPUT_LENGTH + 1),
      });
      await expectFlashRedirect(
        "/admin/site",
        expect.stringContaining(`${MAX_INPUT_LENGTH} characters or fewer`),
        false,
      )(response);
    });

    it("rejects homepage text exceeding max length", async () => {
      const { response } = await adminFormPost("/admin/site", {
        homepageText: "x".repeat(MAX_TEXTAREA_LENGTH + 1),
        websiteTitle: "",
      });
      await expectFlashRedirect(
        "/admin/site",
        expect.stringContaining(`${MAX_TEXTAREA_LENGTH} characters or fewer`),
        false,
      )(response);
    });

    it("saves the complete website title at the shared limit", async () => {
      const title = "x".repeat(MAX_INPUT_LENGTH);
      const { response } = await adminFormPost("/admin/site", {
        websiteTitle: title,
      });
      expectRedirectWithFlash("/admin/site", "Homepage updated")(response);
      expect(settings.websiteTitle).toBe(title);
    });

    it("handles missing fields gracefully", async () => {
      const { response } = await adminFormPost("/admin/site");
      expect(response.status).toBe(302);
    });
  });
});
