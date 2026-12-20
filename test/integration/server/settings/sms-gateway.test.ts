import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { getCurrentSettingsVersion, settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  DEFAULT_SMS_BASE_URL,
  getSmsGatewayConfig,
} from "#shared/sms/gateway.ts";
import {
  expectFlash,
  expectFormError,
} from "#test-utils/assertions/redirect.ts";
import { extractInputValue } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost } from "#test-utils/session.ts";

const post = (data: Record<string, string>) =>
  adminFormPost("/admin/settings/sms-gateway", data);

const credentials = {
  smsGatewayBaseUrl: "https://sms.example.com",
  smsGatewayPassphrase: "a".repeat(12),
  smsGatewayPassword: "private-phone-password",
  smsGatewayUsername: "user",
  smsGatewayWebhookSecret: "whsec_1",
};

const replacement = {
  smsGatewayBaseUrl: "https://other.example.com",
  smsGatewayPassphrase: "another passphrase",
  smsGatewayPassword: "replacement-phone-password",
  smsGatewayUsername: "other",
  smsGatewayWebhookSecret: "whsec_2",
};

const masked = {
  ...credentials,
  smsGatewayPassphrase: MASK_SENTINEL,
  smsGatewayPassword: MASK_SENTINEL,
  smsGatewayWebhookSecret: MASK_SENTINEL,
};

const expectStoredCredentials = (saved = credentials) => {
  expect(getSmsGatewayConfig()).toEqual({
    baseUrl: saved.smsGatewayBaseUrl || DEFAULT_SMS_BASE_URL,
    passphrase: saved.smsGatewayPassphrase,
    password: saved.smsGatewayPassword,
    username: saved.smsGatewayUsername,
  });
  expect(settings.smsGatewayWebhookSecret).toBe(saved.smsGatewayWebhookSecret);
};

const expectRefusal = async (
  changes: Partial<typeof credentials>,
  error: string,
) => {
  const { response } = await post({ ...replacement, ...changes });
  const html = await expectFormError(response, error);
  expectStoredCredentials();
  return html;
};

describeWithEnv("server (admin settings: sms gateway)", { db: true }, () => {
  describe("POST /admin/settings/sms-gateway", () => {
    it("saves all credentials with a 12-character passphrase", async () => {
      const { response } = await post(credentials);

      expectFlash(
        response,
        expect.stringContaining("SMS gateway settings updated"),
      );

      expectStoredCredentials();
    });

    it("refuses an 11-character passphrase without a partial save", async () => {
      await post(credentials);
      await expectRefusal(
        { smsGatewayPassphrase: "a".repeat(11) },
        "End-to-end key (passphrase) must be at least 12 characters",
      );
    });

    it("reports the first oversized field without a partial save", async () => {
      await post(credentials);
      const smsGatewayBaseUrl = `${credentials.smsGatewayBaseUrl}/${"u".repeat(227)}`;
      await expectRefusal(
        {
          smsGatewayBaseUrl,
          smsGatewayPassphrase: "p".repeat(251),
          smsGatewayPassword: "w".repeat(251),
        },
        "Phone app password must be 250 characters or fewer",
      );
      await expectRefusal(
        { smsGatewayBaseUrl },
        "Server URL must be 250 characters or fewer",
      );
      await expectRefusal(
        { smsGatewayWebhookSecret: "s".repeat(251) },
        "Webhook signing secret must be 250 characters or fewer",
      );
    });

    it("keeps the safe draft but refuses masked secrets on a retry with another server", async () => {
      await post(credentials);
      const revision = await getCurrentSettingsVersion();
      const html = await expectRefusal(
        { smsGatewayPassphrase: "too short" },
        "at least 12 characters",
      );
      for (const name of ["smsGatewayBaseUrl", "smsGatewayUsername"] as const) {
        expect(extractInputValue(html, name)).toBe(replacement[name]);
      }
      for (const secret of [
        credentials.smsGatewayPassword,
        credentials.smsGatewayPassphrase,
        credentials.smsGatewayWebhookSecret,
        replacement.smsGatewayPassword,
        replacement.smsGatewayWebhookSecret,
        "too short",
      ]) {
        expect(html).not.toContain(secret);
      }
      await expectRefusal(
        { ...masked, smsGatewayBaseUrl: replacement.smsGatewayBaseUrl },
        "phone app password",
      );
      expect(await getCurrentSettingsVersion()).toBe(revision);
    });

    it("never transfers an individual masked secret to another server or account", async () => {
      await post(credentials);
      const revision = await getCurrentSettingsVersion();
      for (const identity of [
        { smsGatewayUsername: "renamed" },
        { smsGatewayBaseUrl: "" },
        { smsGatewayBaseUrl: `${credentials.smsGatewayBaseUrl}/new-path` },
      ]) {
        const changed = {
          smsGatewayBaseUrl: credentials.smsGatewayBaseUrl,
          smsGatewayUsername: credentials.smsGatewayUsername,
          ...identity,
        };
        for (const name of [
          "smsGatewayPassword",
          "smsGatewayPassphrase",
          "smsGatewayWebhookSecret",
        ]) {
          await expectRefusal({ ...changed, [name]: MASK_SENTINEL }, "Enter");
        }
      }
      expect(await getCurrentSettingsVersion()).toBe(revision);
    });

    it("accepts a fresh connection in one revision and rejects an old tab", async () => {
      await post(credentials);
      const revision = await getCurrentSettingsVersion();
      const { response } = await post(replacement);
      expect(response.status).toBe(303);
      expect(await getCurrentSettingsVersion()).toBe(revision + 1);
      for (const draft of [credentials, masked]) {
        const stale = await post({
          ...draft,
          settingsVersion: String(revision),
        });
        const html = await expectFormError(
          stale.response,
          t("error.settings_changed"),
          409,
        );
        expect(html).toContain('href="/admin/settings/advanced');
        expect(html).not.toContain(credentials.smsGatewayPassword);
        expectStoredCredentials(replacement);
      }
    });

    it("keeps masks for the same account and the same default server", async () => {
      const initial = { ...credentials, smsGatewayBaseUrl: "" };
      await post(initial);
      expectStoredCredentials(initial);
      const { response } = await post({
        ...masked,
        smsGatewayBaseUrl: `${DEFAULT_SMS_BASE_URL}/`,
      });
      expect(response.status).toBe(303);
      expectStoredCredentials(initial);
      const changed = await post(masked);
      await expectFormError(changed.response, "phone app password");
      expectStoredCredentials(initial);
    });

    it("permits the default server without a webhook and rejects an absent masked secret", async () => {
      const { smsGatewayUsername, smsGatewayPassword, smsGatewayPassphrase } =
        credentials;
      const basic = {
        smsGatewayPassphrase,
        smsGatewayPassword,
        smsGatewayUsername,
      };
      const forged = await post({
        ...basic,
        smsGatewayPassword: MASK_SENTINEL,
      });
      await expectFormError(forged.response, "phone app password");
      expect(getSmsGatewayConfig()).toBeNull();
      const { response } = await post(basic);
      expect(response.status).toBe(303);
      const expected = {
        ...credentials,
        smsGatewayBaseUrl: "",
        smsGatewayWebhookSecret: "",
      };
      expectStoredCredentials(expected);
      const invalid = await post({ ...masked, smsGatewayBaseUrl: "" });
      await expectFormError(invalid.response, "webhook");
      expectStoredCredentials(expected);
    });

    it("does not switch a private server to the public server when the field is missing", async () => {
      await post(credentials);
      const { smsGatewayBaseUrl: _url, ...withoutServer } = replacement;
      const { response } = await post(withoutServer);
      await expectFormError(response, "Server URL");
      expectStoredCredentials();
    });

    it("never clears an omitted webhook and permits an explicit blank", async () => {
      await post(credentials);
      const { smsGatewayWebhookSecret: _webhook, ...withoutWebhook } = masked;
      const unchanged = await post(withoutWebhook);
      expect(unchanged.response.status).toBe(303);
      expectStoredCredentials();
      const missing = await post({
        ...withoutWebhook,
        smsGatewayBaseUrl: replacement.smsGatewayBaseUrl,
        smsGatewayPassphrase: replacement.smsGatewayPassphrase,
        smsGatewayPassword: replacement.smsGatewayPassword,
      });
      await expectFormError(missing.response, "webhook");
      expectStoredCredentials();
      const cleared = { ...replacement, smsGatewayWebhookSecret: "" };
      await post(cleared);
      expectStoredCredentials(cleared);
    });

    it("rejects missing or unusable phone app credentials without a partial save", async () => {
      await post(credentials);
      for (const changes of [
        { smsGatewayUsername: "" },
        { smsGatewayUsername: "user:other" },
        { smsGatewayUsername: "名" },
        { smsGatewayPassword: "" },
        { smsGatewayPassword: "bad\npassword" },
        { smsGatewayPassword: "密码" },
        { smsGatewayPassphrase: "" },
      ]) {
        await expectRefusal(changes, "Enter");
      }
      const empty = await post({});
      await expectFormError(empty.response, "Enter");
      expectStoredCredentials();
    });

    it("disconnects only when the owner clears every field", async () => {
      await post(credentials);
      const { response } = await post({
        smsGatewayBaseUrl: "",
        smsGatewayPassphrase: "",
        smsGatewayPassword: "",
        smsGatewayUsername: "",
        smsGatewayWebhookSecret: "",
      });

      expect(response.status).toBe(303);
      expect(getSmsGatewayConfig()).toBeNull();
      expect(settings.smsGatewayUsername).toBe("");
      expect(settings.smsGatewayBaseUrl).toBe("");
      expect(settings.smsGatewayPassword).toBe("");
      expect(settings.smsGatewayPassphrase).toBe("");
      expect(settings.smsGatewayWebhookSecret).toBe("");
    });

    it("keeps login details and tokens in server URLs out of rejected drafts", async () => {
      await post(credentials);
      for (const smsGatewayBaseUrl of [
        "https://login:private-value@sms.example.com",
        "https://sms.example.com?token=private-value",
        "https://sms.example.com#private-value",
      ]) {
        const html = await expectRefusal(
          { smsGatewayBaseUrl },
          "Invalid server URL",
        );
        expect(html).not.toContain("private-value");
      }
      const html = await expectRefusal(
        {
          smsGatewayBaseUrl: "https://user:private-value@sms.example.com",
          smsGatewayPassphrase: "short",
        },
        "at least 12 characters",
      );
      expect(html).not.toContain("private-value");
    });

    it("refuses malformed, HTTP, local and IP addresses without a partial save", async () => {
      await post(credentials);
      for (const smsGatewayBaseUrl of [
        "not a url",
        "http://sms.example.com",
        "https://localhost",
        "https://api.localhost",
        "https://example.local",
        "https://sms.internal",
        "https://10.0.0.1",
        "https://1.1.1.1",
        "https://[::1]/",
        "https://[::ffff:10.0.0.1]/",
      ]) {
        await expectRefusal({ smsGatewayBaseUrl }, "Invalid server URL");
      }
    });
  });
});
