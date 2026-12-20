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
  expectFormError,
} from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { adminGet, testCookie, testCsrfToken } from "#test-utils/session.ts";
import {
  connectEmailProvider,
  settingsFormDraft,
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
  expectFlash(response, expect.stringContaining("unchanged"));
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
      await connectEmailProvider("resend", "re_real_secret_key");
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
      expect(response.status).toBe(303);
      expect(settings.square.accessToken).toBe("EAAAl_original");
      expect(settings.square.locationId).toBe("L_updated");
    });

    it("requires a live token when the owner clears Sandbox mode", async () => {
      const path = "/admin/settings/square";
      const page = "/admin/settings/payment";
      await postSettings(path, {
        squareAccessToken: "EAAA_sandbox_private",
        squareLocationId: "L_sandbox",
        squareSandbox: "on",
      });
      const opened = settingsFormDraft(
        await (await adminGet(page)).text(),
        path,
      );
      expect(opened).toMatchObject({
        squareAccessToken: MASK_SENTINEL,
        squareLocationId: "L_sandbox",
        squareSandbox: "on",
      });
      for (const squareAccessToken of [MASK_SENTINEL, ""]) {
        const refused = await postSettings(path, {
          squareAccessToken,
          squareLocationId: "L_live",
        });
        const html = await expectFormError(refused, "access token");
        expect(html).not.toContain("EAAA_sandbox_private");
        const draft = settingsFormDraft(html, path);
        expect(draft).toMatchObject({
          settingsVersion: opened.settingsVersion,
          squareAccessToken: "",
          squareLocationId: "L_live",
        });
        expect(draft).not.toHaveProperty("squareSandbox");
        expect(settings.square.sandbox).toBe(true);
        expect(settings.square.locationId).toBe("L_sandbox");
        expect(settings.square.accessToken).toBe("EAAA_sandbox_private");
      }
      const saved = await postSettings(path, {
        squareAccessToken: "EAAA_live_private",
        squareLocationId: "L_live",
      });
      expect(saved.status).toBe(303);
      expect(settings.square.sandbox).toBe(false);
      expect(settings.square.accessToken).toBe("EAAA_live_private");
      expect(settings.square.locationId).toBe("L_live");
    });

    it("keeps the Square draft when the provider changes in another tab", async () => {
      const path = "/admin/settings/square";
      await postSettings(path, {
        squareAccessToken: "EAAA_live_private",
        squareLocationId: "L_live",
      });
      const settingsVersion = String(await getCurrentSettingsVersion());
      await settings.update.paymentProvider("stripe");
      const draft = {
        settingsVersion,
        squareLocationId: "L_test",
        squareSandbox: "on",
      };
      const stale = await postSettings(path, {
        ...draft,
        squareAccessToken: "EAAA_test_private",
      });
      const html = await expectFormError(
        stale,
        t("error.settings_changed"),
        409,
      );
      expect(
        settingsFormDraft(html, path, "/admin/settings/payment"),
      ).toMatchObject({
        ...draft,
        squareAccessToken: "",
      });
      expect(html).not.toContain("EAAA_live_private");
      expect(html).not.toContain("EAAA_test_private");
      expect(settings.paymentProvider).toBe("stripe");
      expect(settings.square.sandbox).toBe(false);
      expect(settings.square.locationId).toBe("L_live");
      expect(settings.square.accessToken).toBe("EAAA_live_private");
    });

    it("submitting sentinel or blank email API key does not overwrite existing key", async () => {
      await postSettings("/admin/settings/email", {
        emailApiKey: "re_original_key",
        emailFromAddress: "from@test.com",
        emailProvider: "resend",
      });
      for (const submittedKey of [MASK_SENTINEL, ""]) {
        const response = await postSettings("/admin/settings/email", {
          emailApiKey: submittedKey,
          emailProvider: "resend",
        });
        expect(response.status).toBe(303);
        expect(settings.email.apiKey).toBe("re_original_key");
      }
      expect(settings.email.fromAddress).toBe("from@test.com");
      const cleared = await postSettings("/admin/settings/email", {
        emailFromAddress: "",
        emailProvider: "resend",
      });
      expect(cleared.status).toBe(303);
      expect(settings.email.fromAddress).toBe("");
      expect(settings.email.apiKey).toBe("re_original_key");
    });

    it("keeps the first sender when a stale tab corrects an invalid address", async () => {
      const page = "/admin/settings/emails";
      const path = "/admin/settings/email";
      await connectEmailProvider("resend", "stored-key", "old@example.com");
      const opened = await adminGet(page);
      const original = settingsFormDraft(await opened.text(), path);
      expect(original.settingsOriginal).toMatch(/\S/);
      const first = await postSettings(path, {
        ...original,
        emailFromAddress: "saved@example.com",
      });
      expect(first.status).toBe(303);
      const invalid = await postSettings(path, {
        ...original,
        emailApiKey: "private-replacement",
        emailFromAddress: "broken",
      });
      const html = await expectFormError(invalid, t("fields.validation.email"));
      expect(html).not.toContain("private-replacement");
      const draft = settingsFormDraft(html, path);
      expect(draft).toMatchObject({
        emailFromAddress: "broken",
        settingsOriginal: original.settingsOriginal,
        settingsVersion: original.settingsVersion,
      });
      const corrected = await postSettings(path, {
        ...draft,
        emailFromAddress: "corrected@example.com",
      });
      const refused = await expectFormError(
        corrected,
        t("error.settings_changed"),
        409,
      );
      expect(settingsFormDraft(refused, path, page)).toMatchObject({
        emailFromAddress: "corrected@example.com",
        settingsOriginal: original.settingsOriginal,
        settingsVersion: original.settingsVersion,
      });
      expect(settings.email.fromAddress).toBe("saved@example.com");
      expect(settings.email.apiKey).toBe("stored-key");
    });

    it("keeps the provider and sender with their key until a replacement arrives", async () => {
      const path = "/admin/settings/email";
      const initial = {
        emailApiKey: "resend-key",
        emailFromAddress: "old@example.com",
        emailProvider: "resend",
      };
      await postSettings(path, initial);
      const revision = await getCurrentSettingsVersion();
      const next = {
        emailFromAddress: "new@example.com",
        emailProvider: "postmark",
      };
      for (const emailApiKey of ["", MASK_SENTINEL]) {
        const refused = await postSettings(path, { ...next, emailApiKey });
        await expectFormError(refused, "API key");
        expect(await getCurrentSettingsVersion()).toBe(revision);
      }
      await postSettings(path, { ...next, emailApiKey: "postmark-key" });
      expect(await getCurrentSettingsVersion()).toBe(revision + 1);
      const stale = await postSettings(path, {
        ...initial,
        settingsVersion: String(revision),
      });
      const html = await expectFormError(
        stale,
        t("error.settings_changed"),
        409,
      );
      expect(settingsFormDraft(html, path)).toMatchObject({
        emailApiKey: "",
        emailFromAddress: initial.emailFromAddress,
        emailProvider: initial.emailProvider,
        settingsVersion: String(revision),
      });
      expect(html).not.toContain(initial.emailApiKey);
      expect(html).not.toContain("postmark-key");
      expect(settings.email.provider).toBe("postmark");
      expect(settings.email.apiKey).toBe("postmark-key");
      expect(settings.email.fromAddress).toBe("new@example.com");
    });

    it("empty Stripe key rejected when no key is configured", async () => {
      await settings.update.paymentProvider("stripe");
      await expectFormError(
        await postSettings("/admin/settings/stripe", { stripeSecretKey: "" }),
        "required",
      );
    });

    it("rejects a blank or masked Square access token when none is saved", async () => {
      await settings.update.paymentProvider("square");
      for (const squareAccessToken of ["", MASK_SENTINEL]) {
        await expectFormError(
          await postSettings("/admin/settings/square", {
            squareAccessToken,
            squareLocationId: "L_test",
          }),
          "required",
        );
        expect(settings.square.locationId).toBe("");
      }
    });
  });
});
