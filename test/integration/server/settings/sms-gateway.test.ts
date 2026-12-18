import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { settings } from "#db/settings.ts";
import { SMS_PASSPHRASE_MIN_LENGTH } from "#shared/sms/e2e.ts";
import { getSmsGatewayConfig } from "#shared/sms/gateway.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost } from "#test-utils/session.ts";

const post = (data: Record<string, string>) =>
  adminFormPost("/admin/settings/sms-gateway", data);

describeWithEnv("server (admin settings: sms gateway)", { db: true }, () => {
  describe("POST /admin/settings/sms-gateway", () => {
    it("saves credentials, passphrase, webhook secret and base URL", async () => {
      const { response } = await post({
        smsGatewayBaseUrl: "https://sms.example.com",
        smsGatewayPassphrase: "long-enough-passphrase",
        smsGatewayPassword: "pw",
        smsGatewayUsername: "user",
        smsGatewayWebhookSecret: "whsec_1",
      });

      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("SMS gateway settings updated"),
      );

      const cfg = getSmsGatewayConfig();
      expect(cfg).not.toBeNull();
      expect(cfg!.username).toBe("user");
      expect(cfg!.password).toBe("pw");
      expect(cfg!.passphrase).toBe("long-enough-passphrase");
      expect(cfg!.baseUrl).toBe("https://sms.example.com");
      expect(settings.smsGatewayWebhookSecret).toBe("whsec_1");
    });

    it("accepts a passphrase exactly at the minimum length", async () => {
      const exact = "a".repeat(SMS_PASSPHRASE_MIN_LENGTH);
      const { response } = await post({
        smsGatewayPassphrase: exact,
        smsGatewayPassword: "pw",
        smsGatewayUsername: "user",
      });

      expect(response.status).toBe(302);
      expect(getSmsGatewayConfig()!.passphrase).toBe(exact);
    });

    it("masked secrets leave the stored values unchanged", async () => {
      await post({
        smsGatewayPassphrase: "first-passphrase",
        smsGatewayPassword: "pw1",
        smsGatewayUsername: "user",
      });

      await post({
        smsGatewayPassphrase: MASK_SENTINEL,
        smsGatewayPassword: MASK_SENTINEL,
        smsGatewayUsername: "renamed",
      });

      const cfg = getSmsGatewayConfig();
      expect(cfg!.username).toBe("renamed");
      expect(cfg!.password).toBe("pw1");
      expect(cfg!.passphrase).toBe("first-passphrase");
    });

    it("empty secrets clear the stored values", async () => {
      await post({
        smsGatewayPassphrase: "first-passphrase",
        smsGatewayPassword: "pw1",
        smsGatewayUsername: "user",
      });

      await post({
        smsGatewayPassphrase: "",
        smsGatewayPassword: "",
        smsGatewayUsername: "user",
      });

      // Cleared password/passphrase → no longer fully configured
      expect(getSmsGatewayConfig()).toBeNull();
      expect(settings.smsGatewayPassword).toBe("");
      expect(settings.smsGatewayPassphrase).toBe("");
    });

    it("rejects an invalid server URL", async () => {
      const { response } = await post({
        smsGatewayBaseUrl: "not a url",
        smsGatewayUsername: "user",
      });

      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Invalid server URL"),
        false,
      );
      // Nothing persisted on a validation failure
      expect(settings.smsGatewayUsername).toBe("");
    });

    it("rejects a plaintext http URL", async () => {
      const { response } = await post({
        smsGatewayBaseUrl: "http://sms.example.com",
        smsGatewayUsername: "user",
      });

      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Invalid server URL"),
        false,
      );
    });

    it("rejects localhost, internal hosts and IP addresses", async () => {
      for (const url of [
        "https://localhost",
        "https://api.localhost",
        "https://example.local",
        "https://1.1.1.1",
        "https://[::1]/",
        "https://[::ffff:10.0.0.1]/",
      ]) {
        const { response } = await post({
          smsGatewayBaseUrl: url,
          smsGatewayUsername: "user",
        });

        expect(response.status).toBe(302);
        expectFlash(
          response,
          expect.stringContaining("Invalid server URL"),
          false,
        );
      }
    });
  });
});
