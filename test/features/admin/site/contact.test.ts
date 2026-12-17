import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectFlash,
  expectRedirectWithFlash,
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
  expectRedirect,
} from "#test-utils/assertions.ts";
import { hasCheckedInput } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, adminGet, testCookie } from "#test-utils/session.ts";
import { useFeatures } from "#test-utils/settings.ts";

describeWithEnv("server (admin site contact)", { db: true }, () => {
  useFeatures("site");
  describe("GET /admin/site/contact", () => {
    it("shows contact editor when authenticated", async () => {
      const response = await adminGet("/admin/site/contact");
      await expectHtmlResponse(
        response,
        200,
        "Contact page",
        "contactPageText",
        "Formatting help",
      );
    });

    it("shows the contact form toggle even without Botpoison", async () => {
      const response = await adminGet("/admin/site/contact");
      const html = await response.text();
      expectIncludesAll(html, [
        "contactFormEnabled",
        "Enable contact form",
        "No spam-protection provider is configured",
      ]);
    });

    it("displays existing contact text", async () => {
      await settings.update.contactPageText("Call us!");
      const response = await adminGet("/admin/site/contact");
      const html = await response.text();
      assertStringIncludes(html, "Call us!");
    });

    it("displays success message from flash cookie", async () => {
      const cookie = await testCookie();
      const response = await awaitTestRequest(
        `/admin/site/contact?flash=${FLASH_TEST_ID}`,
        {
          cookie: `${cookie}; ${flashCookieHeader("Contact page updated")}`,
        },
      );
      const html = await response.text();
      assertStringIncludes(html, "Contact page updated");
    });

    it("displays error message from flash cookie", async () => {
      const cookie = await testCookie();
      const response = await awaitTestRequest(
        `/admin/site/contact?flash=${FLASH_TEST_ID}`,
        {
          cookie: `${cookie}; ${flashCookieHeader(
            "Something went wrong",
            false,
          )}`,
        },
      );
      const html = await response.text();
      assertStringIncludes(html, "Something went wrong");
    });
  });

  describe("POST /admin/site/contact", () => {
    it("saves contact page text", async () => {
      const { response } = await adminFormPost("/admin/site/contact", {
        contactPageText: "Email us!",
      });
      expectRedirectWithFlash(
        "/admin/site/contact",
        "Contact page updated",
      )(response);
      expect(settings.contactPageText).toBe("Email us!");
    });

    it("clears contact text when empty", async () => {
      await settings.update.contactPageText("Old text");
      const { response } = await adminFormPost("/admin/site/contact", {
        contactPageText: "",
      });
      expect(response.status).toBe(302);
      expect(settings.contactPageText).toBe("");
    });

    it("rejects text exceeding max length", async () => {
      const { response } = await adminFormPost("/admin/site/contact", {
        contactPageText: "x".repeat(MAX_TEXTAREA_LENGTH + 1),
      });
      await expectFlashRedirect(
        "/admin/site/contact",
        expect.stringContaining(
          `Contact page text must be ${MAX_TEXTAREA_LENGTH} characters or fewer`,
        ),
        false,
      )(response);
    });

    it("handles missing field gracefully", async () => {
      const { response } = await adminFormPost("/admin/site/contact");
      expect(response.status).toBe(302);
    });
  });
});

describeWithEnv(
  "server (admin site contact form)",
  {
    db: true,
    env: {
      BOTPOISON_PUBLIC_KEY: "pk_test_public",
      BOTPOISON_SECRET_KEY: "sk_test_secret",
    },
  },
  () => {
    useFeatures("site");
    describe("GET /admin/site/contact with Botpoison configured", () => {
      it("shows the contact form toggle", async () => {
        const response = await adminGet("/admin/site/contact");
        await expectHtmlResponse(
          response,
          200,
          "Contact form",
          "contactFormEnabled",
          "Enable contact form",
        );
      });

      it("notes that Botpoison spam protection is active", async () => {
        const response = await adminGet("/admin/site/contact");
        const html = await response.text();
        assertStringIncludes(html, "Botpoison is active");
      });

      // The full note, not just "Set a business email": the settings nag says
      // that much on its own, so the short phrase can't tell the two apart.
      const businessEmailNote =
        "Set a business email on the Emails settings page to receive contact form";

      it("warns when no business email is set", async () => {
        const response = await adminGet("/admin/site/contact");
        const html = await response.text();
        assertStringIncludes(html, businessEmailNote);
      });

      it("hides the business-email warning once one is set", async () => {
        await settings.update.businessEmail("owner@example.com");
        const response = await adminGet("/admin/site/contact");
        const html = await response.text();
        assert(!html.includes(businessEmailNote));
      });

      it("reflects the enabled state in the checkbox", async () => {
        await settings.update.contactFormEnabled(true);
        const response = await adminGet("/admin/site/contact");
        const html = await response.text();
        expect(hasCheckedInput(html, "contactFormEnabled", "true")).toBe(true);
      });

      it("leaves the checkbox unchecked when disabled", async () => {
        const response = await adminGet("/admin/site/contact");
        const html = await response.text();
        expect(hasCheckedInput(html, "contactFormEnabled", "true")).toBe(false);
      });
    });

    describe("POST /admin/site/contact/form", () => {
      it("enables the contact form", async () => {
        const { response } = await adminFormPost("/admin/site/contact/form", {
          contactFormEnabled: "true",
        });
        expectRedirect(response, "/admin/site/contact");
        expectFlash(response, "Contact form enabled");
        expect(settings.contactFormEnabled).toBe(true);
      });

      it("disables the contact form when the box is unchecked", async () => {
        await settings.update.contactFormEnabled(true);
        const { response } = await adminFormPost(
          "/admin/site/contact/form",
          {},
        );
        expectRedirect(response, "/admin/site/contact");
        expectFlash(response, "Contact form disabled");
        expect(settings.contactFormEnabled).toBe(false);
      });
    });
  },
);
