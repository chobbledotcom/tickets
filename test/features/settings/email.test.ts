/**
 * Technical contracts for the email settings routes, beside the story
 * `@story:settings.connecting-an-email-provider`.
 *
 * The story owns the owner's journey: connecting a provider and being told it
 * was kept, changing provider with a new key, disconnecting, and
 * every answer a test send can get back (including its form anchor and flash).
 *
 * These own crafted POSTs a browser cannot make: an unknown provider, an
 * omitted provider field, a test send with no provider configured, and an
 * invalid from-address bypassing `<input type="email">`.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, postFormAs, testCookie } from "#test-utils/session.ts";
import {
  seedEmailSettings,
  storedEmailSettings,
} from "#test-utils/settings.ts";

/** Where the connection form's redirect lands: the messages page, anchored to
 * the form that was sent, so the flash appears beside the boxes it is about. */
const SETTINGS_FORM_URL =
  "/admin/settings/emails?form=settings-email#settings-email";

describeWithEnv("server (admin settings: email)", { db: true }, () => {
  describe("POST /admin/settings/email", () => {
    it("rejects a provider the site has never heard of", async () => {
      // The form offers a list of the providers the site supports, so a value
      // outside it is one only a crafted send can carry.
      const { response } = await adminFormPost("/admin/settings/email", {
        emailProvider: "invalid-provider",
      });

      expectRedirectWithFlash(
        SETTINGS_FORM_URL,
        expect.stringContaining("Invalid email provider"),
        false,
      )(response);
    });

    it("treats a send with no provider field as turning email off", async () => {
      // The form always carries the field, so this send is one no browser
      // could have made. The story owns choosing "no provider" on the page.
      await seedEmailSettings({
        apiKey: "key-on-file",
        from: "tickets@example.com",
        provider: "resend",
      });
      const response = await postFormAs(
        "/admin/settings/email",
        await testCookie(),
      );
      expectRedirectWithFlash(
        SETTINGS_FORM_URL,
        "Email provider disabled",
      )(response);
      expect(await storedEmailSettings()).toEqual({
        apiKey: "",
        from: "",
        provider: "",
      });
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

  it("refuses a from-address that is not an address", async () => {
    // The box is an <input type="email">, so a browser blocks this value
    // before the route ever runs. Only a crafted send reaches the check, which
    // is why the story does not claim this journey.
    const { response } = await adminFormPost("/admin/settings/email", {
      email_api_key: "re_test_123",
      emailFromAddress: "not-an-email",
      emailProvider: "resend",
    });

    expectRedirectWithFlash(
      SETTINGS_FORM_URL,
      expect.stringContaining("Invalid from-address format"),
      false,
    )(response);
  });
});
