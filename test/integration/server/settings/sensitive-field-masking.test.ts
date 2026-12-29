import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { getCurrentSettingsVersion, settings } from "#db/settings.ts";
import { t } from "#i18n";
import { handleRequest } from "#routes";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import {
  expectFlash,
  followRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { adminGet, testCookie, testCsrfToken } from "#test-utils/session.ts";
import {
  seedEmailSettings,
  withSuccessfulStripeWebhook,
} from "#test-utils/settings.ts";

/** POST a settings form with a valid CSRF token and the admin cookie. */
const postSettings = async (
  path: string,
  fields: Record<string, string>,
): Promise<Response> =>
  handleRequest(
    mockFormRequest(
      path,
      {
        csrfToken: await testCsrfToken(),
        settingsVersion: String(await getCurrentSettingsVersion()),
        ...fields,
      },
      await testCookie(),
    ),
  );

/** Assert the page at `path` masks `secret` behind the sentinel. */
const expectMaskedAt = async (path: string, secret: string): Promise<void> => {
  const response = await adminGet(path);
  const html = await response.text();
  assertStringIncludes(html, MASK_SENTINEL);
  assert(!html.includes(secret));
};

/** Assert a redirect with the "unchanged" flash (a preserved secret). */
const expectUnchangedFlash = (response: Response): void => {
  expect(response.status).toBe(302);
  expectFlash(response, expect.stringContaining("unchanged"));
};

/** Assert a redirect with the "required" error flash (a rejected empty value). */
const expectRequiredError = (response: Response): void => {
  expect(response.status).toBe(302);
  expectFlash(response, expect.stringContaining("required"), false);
};

describeWithEnv("server (admin settings)", { db: true }, () => {
  afterEach(() => {
    setDemoModeForTest(false);
  });

  describe("sensitive field masking", () => {
    it("shows mask sentinel for configured Stripe key", async () => {
      await settings.update.paymentProvider("stripe");
      await withSuccessfulStripeWebhook(async () => {
        await postSettings("/admin/settings/stripe", {
          stripeSecretKey: "sk_test_real_secret",
        });
        await expectMaskedAt("/admin/settings/payment", "sk_test_real_secret");
      });
    });

    it("shows mask sentinel for configured Square token", async () => {
      await settings.update.paymentProvider("square");
      await postSettings("/admin/settings/square", {
        squareAccessToken: "EAAAl_real_secret",
        squareLocationId: "L_test_loc",
      });
      await expectMaskedAt("/admin/settings/payment", "EAAAl_real_secret");
    });

    it("shows mask sentinel for configured email API key", async () => {
      await seedEmailSettings({
        apiKey: "re_real_secret_key",
        provider: "resend",
      });
      await expectMaskedAt("/admin/settings/emails", "re_real_secret_key");
    });

    it("submitting sentinel for Stripe key does not overwrite existing key", async () => {
      await settings.update.paymentProvider("stripe");
      await withSuccessfulStripeWebhook(async () => {
        await postSettings("/admin/settings/stripe", {
          stripeSecretKey: "sk_test_original",
        });
        const response = await postSettings("/admin/settings/stripe", {
          stripeSecretKey: MASK_SENTINEL,
        });
        expectUnchangedFlash(response);
        expect(settings.stripe.secretKey).toBe("sk_test_original");
      });
    });

    it("submitting sentinel for Square token preserves token but updates location", async () => {
      await settings.update.paymentProvider("square");
      await postSettings("/admin/settings/square", {
        squareAccessToken: "EAAAl_original",
        squareLocationId: "L_original",
      });
      const response = await postSettings("/admin/settings/square", {
        squareAccessToken: MASK_SENTINEL,
        squareLocationId: "L_updated",
      });
      expect(response.status).toBe(302);
      expect(settings.square.accessToken).toBe("EAAAl_original");
      expect(settings.square.locationId).toBe("L_updated");
    });

    it("keeps saved Square credentials when an access token goes in Location ID", async () => {
      const path = "/admin/settings/square";
      await postSettings(path, {
        squareAccessToken: "EAAA_original",
        squareLocationId: "L_original",
      });
      for (const squareLocationId of [
        "EAAA_misplaced",
        "sq0atp-legacy",
        "sandbox-sq0atp-legacy",
        "eyJheader.payload.signature",
      ]) {
        const response = await postSettings(path, {
          squareAccessToken: "EAAA_replacement",
          squareLocationId,
          squareSandbox: "on",
        });
        expectFlash(
          response,
          "That looks like a Square access token, not a Location ID. Copy the Location ID from your Square Dashboard.",
          false,
        );
        const page = await followRedirectWithFlash(
          response,
          handleRequest,
          await testCookie(),
        );
        const html = await page.text();
        expect(html).toContain('name="squareLocationId"');
        expect(html).not.toContain(squareLocationId);
        expect(html).not.toContain("EAAA_replacement");
        expect(settings.square.locationId).toBe("L_original");
        expect(settings.square.accessToken).toBe("EAAA_original");
        expect(settings.square.sandbox).toBe(false);
      }
    });

    it("requires a live token when the owner clears Sandbox mode", async () => {
      const path = "/admin/settings/square";
      const page = "/admin/settings/payment";
      await postSettings(path, {
        squareAccessToken: "EAAA_sandbox_private",
        squareLocationId: "L_sandbox",
        squareSandbox: "on",
      });
      const opened = await (await adminGet(page)).text();
      expect(opened).toContain(`value="${MASK_SENTINEL}"`);
      expect(opened).toContain('value="L_sandbox"');
      expect(opened).toMatch(/<input[^>]*checked[^>]*name="squareSandbox"/);
      for (const squareAccessToken of [MASK_SENTINEL, ""]) {
        const refused = await postSettings(path, {
          squareAccessToken,
          squareLocationId: "L_live",
        });
        expectFlash(refused, expect.stringContaining("access token"), false);
        const html = await (
          await followRedirectWithFlash(
            refused,
            handleRequest,
            await testCookie(),
          )
        ).text();
        expect(html).not.toContain("EAAA_sandbox_private");
        expect(html).not.toContain(MASK_SENTINEL);
        expect(html).not.toContain('value="L_sandbox"');
        expect(html).not.toContain('value="L_live"');
        const checkbox =
          html.match(/<input[^>]*name="squareSandbox"[^>]*>/)?.[0] ?? "";
        assert(!checkbox.includes("checked"));
        expect(settings.square.sandbox).toBe(true);
        expect(settings.square.locationId).toBe("L_sandbox");
        expect(settings.square.accessToken).toBe("EAAA_sandbox_private");
      }
      const saved = await postSettings(path, {
        squareAccessToken: "EAAA_live_private",
        squareLocationId: "L_live",
      });
      expect(saved.status).toBe(302);
      expect(settings.square.sandbox).toBe(false);
      expect(settings.square.accessToken).toBe("EAAA_live_private");
      expect(settings.square.locationId).toBe("L_live");
    });

    it("keeps the Square sandbox draft when the provider changes in another tab", async () => {
      const path = "/admin/settings/square";
      await postSettings(path, {
        squareAccessToken: "EAAA_live_private",
        squareLocationId: "L_live",
      });
      const settingsVersion = String(await getCurrentSettingsVersion());
      await settings.update.paymentProvider("stripe");
      const stale = await postSettings(path, {
        settingsVersion,
        squareAccessToken: "EAAA_test_private",
        squareLocationId: "L_test",
        squareSandbox: "on",
      });
      expectFlash(stale, t("error.settings_changed"), false);
      const html = await (
        await followRedirectWithFlash(stale, handleRequest, await testCookie())
      ).text();
      expect(html).toContain('action="/admin/settings/square"');
      const checkbox =
        html.match(/<input[^>]*name="squareSandbox"[^>]*>/)?.[0] ?? "";
      assertStringIncludes(checkbox, "checked");
      expect(html).not.toContain("EAAA_live_private");
      expect(html).not.toContain("EAAA_test_private");
      expect(html).not.toContain(MASK_SENTINEL);
      expect(settings.paymentProvider).toBe("stripe");
      expect(settings.square.sandbox).toBe(false);
      expect(settings.square.locationId).toBe("L_live");
      expect(settings.square.accessToken).toBe("EAAA_live_private");
    });

    it("submitting sentinel for Square webhook key does not overwrite", async () => {
      await postSettings("/admin/settings/square-webhook", {
        squareWebhookSignatureKey: "sig_original",
      });
      const response = await postSettings("/admin/settings/square-webhook", {
        squareWebhookSignatureKey: MASK_SENTINEL,
      });
      expectUnchangedFlash(response);
    });

    it("submitting sentinel for email API key does not overwrite existing key", async () => {
      await postSettings("/admin/settings/email", {
        emailApiKey: "re_original_key",
        emailFromAddress: "from@test.com",
        emailProvider: "resend",
      });
      const response = await postSettings("/admin/settings/email", {
        emailApiKey: MASK_SENTINEL,
        emailProvider: "resend",
      });
      expect(response.status).toBe(302);
      expect(settings.email.apiKey).toBe("re_original_key");
    });

    it("submitting new value still updates the key", async () => {
      await settings.update.paymentProvider("stripe");
      await withSuccessfulStripeWebhook(async () => {
        await postSettings("/admin/settings/stripe", {
          stripeSecretKey: "sk_test_old",
        });
        await postSettings("/admin/settings/stripe", {
          stripeSecretKey: "sk_test_new",
        });
        expect(settings.stripe.secretKey).toBe("sk_test_new");
      });
    });

    it("empty Stripe key with existing key is a no-op", async () => {
      await settings.update.paymentProvider("stripe");
      await withSuccessfulStripeWebhook(async () => {
        await postSettings("/admin/settings/stripe", {
          stripeSecretKey: "sk_test_keep_me",
        });
        const response = await postSettings("/admin/settings/stripe", {
          stripeSecretKey: "",
        });
        expectUnchangedFlash(response);
        expect(settings.stripe.secretKey).toBe("sk_test_keep_me");
      });
    });

    it("empty Stripe key rejected when no key is configured", async () => {
      await settings.update.paymentProvider("stripe");
      expectRequiredError(
        await postSettings("/admin/settings/stripe", { stripeSecretKey: "" }),
      );
    });

    it("rejects a blank or masked Square access token when none is saved", async () => {
      await settings.update.paymentProvider("square");
      for (const squareAccessToken of ["", MASK_SENTINEL]) {
        expectRequiredError(
          await postSettings("/admin/settings/square", {
            squareAccessToken,
            squareLocationId: "L_test",
          }),
        );
        expect(settings.square.locationId).toBe("");
      }
    });

    it("empty Square token with existing token preserves it", async () => {
      await settings.update.paymentProvider("square");
      await postSettings("/admin/settings/square", {
        squareAccessToken: "EAAAl_keep_me",
        squareLocationId: "L_orig",
      });
      const response = await postSettings("/admin/settings/square", {
        squareAccessToken: "",
        squareLocationId: "L_new",
      });
      expect(response.status).toBe(302);
      expect(settings.square.accessToken).toBe("EAAAl_keep_me");
      expect(settings.square.locationId).toBe("L_new");
    });

    it("empty email API key with existing key preserves it", async () => {
      await postSettings("/admin/settings/email", {
        emailApiKey: "re_keep_me",
        emailFromAddress: "from@test.com",
        emailProvider: "resend",
      });
      const response = await postSettings("/admin/settings/email", {
        emailApiKey: "",
        emailFromAddress: "from@test.com",
        emailProvider: "resend",
      });
      expect(response.status).toBe(302);
      expect(settings.email.apiKey).toBe("re_keep_me");
    });

    it("empty Square webhook key rejected", async () => {
      expectRequiredError(
        await postSettings("/admin/settings/square-webhook", {
          squareWebhookSignatureKey: "",
        }),
      );
    });
  });
});
