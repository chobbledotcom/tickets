import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { settings } from "#db/settings.ts";
import { getSmsGatewayConfig } from "#shared/sms/gateway.ts";
import {
  expectErrorFlash,
  expectFlash,
} from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost } from "#test-utils/session.ts";

const post = (data: Record<string, string>) =>
  adminFormPost("/admin/settings/sms-gateway", data);

const credentials = {
  smsGatewayBaseUrl: "https://sms.example.com",
  smsGatewayPassphrase: "a".repeat(12),
  smsGatewayPassword: "pw",
  smsGatewayUsername: "user",
  smsGatewayWebhookSecret: "whsec_1",
};

const expectStoredCredentials = (username = credentials.smsGatewayUsername) => {
  expect(getSmsGatewayConfig()).toEqual({
    baseUrl: credentials.smsGatewayBaseUrl,
    passphrase: credentials.smsGatewayPassphrase,
    password: credentials.smsGatewayPassword,
    username,
  });
  expect(settings.smsGatewayWebhookSecret).toBe(
    credentials.smsGatewayWebhookSecret,
  );
};

const expectRefusal = async (
  changes: Partial<typeof credentials>,
  error: string,
) => {
  const { response } = await post({
    smsGatewayBaseUrl: "https://other.example.com",
    smsGatewayPassphrase: "another passphrase",
    smsGatewayPassword: "new-password",
    smsGatewayUsername: "other",
    smsGatewayWebhookSecret: "whsec_2",
    ...changes,
  });
  expectErrorFlash(response, error);
  expectStoredCredentials();
};

describeWithEnv("server (admin settings: sms gateway)", { db: true }, () => {
  describe("POST /admin/settings/sms-gateway", () => {
    it("saves all credentials with a 12-character passphrase", async () => {
      const { response } = await post(credentials);

      expect(response.status).toBe(302);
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

    it("masked secrets leave the stored values unchanged", async () => {
      await post(credentials);

      await post({
        ...credentials,
        smsGatewayPassphrase: MASK_SENTINEL,
        smsGatewayPassword: MASK_SENTINEL,
        smsGatewayUsername: "renamed",
        smsGatewayWebhookSecret: MASK_SENTINEL,
      });

      expectStoredCredentials("renamed");
    });

    it("empty secrets clear the stored values", async () => {
      await post(credentials);

      await post({
        smsGatewayPassphrase: "",
        smsGatewayPassword: "",
        smsGatewayUsername: "user",
        smsGatewayWebhookSecret: "",
      });

      expect(getSmsGatewayConfig()).toBeNull();
      expect(settings.smsGatewayPassword).toBe("");
      expect(settings.smsGatewayPassphrase).toBe("");
      expect(settings.smsGatewayWebhookSecret).toBe("");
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
