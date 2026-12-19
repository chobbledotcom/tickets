/**
 * Technical contracts for the email settings routes, beside the story
 * `@story:settings.connecting-an-email-provider` and the declarative email
 * form schema tests (`test/shared/settings/fields.test.ts`).
 *
 * This owns the crafted POST a browser cannot make: a test send with no
 * provider configured.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

/** Where the connection form's redirect lands: the messages page, anchored to
 * the form that was sent, so the flash appears beside the boxes it is about. */
const SETTINGS_FORM_URL =
  "/admin/settings/emails?form=settings-email#settings-email";

describeWithEnv("server (admin settings: email)", { db: true }, () => {
  describe("POST /admin/settings/email", () => {
    it("disconnects and clears all three settings even with a non-dotted sender address", async () => {
      await adminFormPost("/admin/settings/email", {
        emailApiKey: "re_live_123",
        emailFromAddress: "live@example.com",
        emailProvider: "resend",
      });

      const { response } = await adminFormPost("/admin/settings/email", {
        emailApiKey: "",
        emailFromAddress: "sender@localhost",
        emailProvider: "",
      });

      expectRedirectWithFlash(
        SETTINGS_FORM_URL,
        expect.stringContaining("disabled"),
      )(response);
      const page = await (await adminGet("/admin/settings/emails")).text();
      expect(page).not.toContain("live@example.com");
      expect(page).not.toContain("sender@localhost");
      const { response: testSend } = await adminFormPost(
        "/admin/settings/email/test",
      );
      expectRedirectWithFlash(
        SETTINGS_FORM_URL,
        expect.stringContaining("Email not configured"),
        false,
      )(testSend);
    });

    it("refuses a non-dotted sender address when keeping a provider connected", async () => {
      await adminFormPost("/admin/settings/email", {
        emailApiKey: "re_live_123",
        emailFromAddress: "live@example.com",
        emailProvider: "resend",
      });

      const { response } = await adminFormPost("/admin/settings/email", {
        emailApiKey: "",
        emailFromAddress: "sender@localhost",
        emailProvider: "resend",
      });

      expectRedirectWithFlash(
        SETTINGS_FORM_URL,
        expect.stringContaining("valid email address"),
        false,
      )(response);
      const page = await (await adminGet("/admin/settings/emails")).text();
      expect(page).toContain('value="live@example.com"');
      expect(page).toContain('selected value="resend"');
    });
  });

  describe("POST /admin/settings/email/test", () => {
    it("refuses a test send with no provider configured", async () => {
      // The page offers no test button until a provider is connected, so this
      // send is one no browser could have made either.
      const { response } = await adminFormPost("/admin/settings/email/test");

      expectRedirectWithFlash(
        SETTINGS_FORM_URL,
        expect.stringContaining("Email not configured"),
        false,
      )(response);
    });
  });
});
