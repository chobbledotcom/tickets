import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { settings } from "#db/settings.ts";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import { sumupApi } from "#shared/sumup/index.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import {
  assertJson,
  expectIncludesAll,
  inputNamed,
  redirectFormId,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withMocks } from "#test-utils/mocks.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

describeWithEnv("server (admin settings)", { db: true }, () => {
  afterEach(() => {
    setDemoModeForTest(false);
  });

  describe("POST /admin/settings/sumup", () => {
    it("rejects a missing merchant code", async () => {
      const { response } = await adminFormPost("/admin/settings/sumup", {
        sumupApiKey: "sk_test_1",
        sumupMerchantCode: "",
      });
      expect(response.status).toBe(302);
      expectFlash(response, expect.stringContaining("Merchant code"), false);
    });

    it("rejects a missing API key when none is stored", async () => {
      const { response } = await adminFormPost("/admin/settings/sumup", {
        sumupApiKey: "",
        sumupMerchantCode: "MC1",
      });
      expect(response.status).toBe(302);
      expectFlash(response, expect.stringContaining("required"), false);
    });

    it("rejects configuration when the site currency is unsupported", async () => {
      settings.setForTest({ currency: "AUD" });
      try {
        const { response } = await adminFormPost("/admin/settings/sumup", {
          sumupApiKey: "sk_test_1",
          sumupMerchantCode: "MC1",
        });
        expect(response.status).toBe(302);
        expectFlash(
          response,
          "SumUp cannot take payments in AUD. Choose a different payment provider.",
          false,
        );
      } finally {
        settings.clearTestOverride("currency");
      }
    });

    it("refuses configuration in demo mode", async () => {
      setDemoModeForTest(true);
      const { response } = await adminFormPost("/admin/settings/sumup", {
        sumupApiKey: "sk_test_1",
        sumupMerchantCode: "MC1",
      });
      expect(response.status).toBe(302);
      expectFlash(response, expect.stringContaining("demo mode"), false);
    });

    it("stores new credentials and selects SumUp as the provider", async () => {
      const { response } = await adminFormPost("/admin/settings/sumup", {
        sumupApiKey: "sk_live_new",
        sumupMerchantCode: "MC_new",
      });
      expect(response.status).toBe(302);
      expectFlash(response, expect.stringContaining("SumUp credentials"));
      // Flash anchors back to the SumUp form — the exact form id.
      expect(redirectFormId(response)).toBe("settings-sumup");
      expect(settings.paymentProvider).toBe("sumup");
      expect(settings.sumup.merchantCode).toBe("MC_new");
    });

    it("keeps the stored key when the field is left masked", async () => {
      await settings.update.sumup.apiKey("sk_test_keep");
      const { response } = await adminFormPost("/admin/settings/sumup", {
        sumupApiKey: MASK_SENTINEL,
        sumupMerchantCode: "MC_keep",
      });
      expect(response.status).toBe(302);
      expect(settings.sumup.apiKey).toBe("sk_test_keep");
      expect(settings.sumup.merchantCode).toBe("MC_keep");
    });
  });

  describe("settings page (SumUp form)", () => {
    it("shows the not-configured message and hides the test button", async () => {
      await settings.update.paymentProvider("sumup");
      const response = await adminGet("/admin/settings/payment");
      const html = await response.text();
      assertStringIncludes(html, "No SumUp credentials are saved");
      assert(!html.includes("sumup-test-btn"));
    });

    it("disables browser autocomplete on the SumUp credential fields", async () => {
      await settings.update.paymentProvider("sumup");
      const response = await adminGet("/admin/settings/payment");
      const html = await response.text();
      assertStringIncludes(
        inputNamed(html, "sumupApiKey"),
        'autocomplete="off"',
      );
      assertStringIncludes(
        inputNamed(html, "sumupMerchantCode"),
        'autocomplete="off"',
      );
    });

    it("shows the configured message and the test button", async () => {
      await adminFormPost("/admin/settings/sumup", {
        sumupApiKey: "sk_test_configured",
        sumupMerchantCode: "MC_configured",
      });
      const response = await adminGet("/admin/settings/payment");
      const html = await response.text();
      expectIncludesAll(html, [
        "Your SumUp credentials are saved",
        "sumup-test-btn",
      ]);
    });
  });

  describe("POST /admin/settings/sumup/test", () => {
    it("returns the connection test result as rendered lines", async () => {
      await withMocks(
        () =>
          stub(sumupApi, "testSumupConnection", () =>
            Promise.resolve({
              apiKey: { valid: true },
              currency: { code: "GBP", supported: true },
              merchant: { configured: true, merchantCode: "MC1" },
              ok: true,
            }),
          ),
        async () => {
          const { response } = await adminFormPost(
            "/admin/settings/sumup/test",
          );
          await assertJson(Promise.resolve(response), 200, (json) => {
            expect(json.ok).toBe(true);
            expect(json.lines).toEqual([
              "API Key: Valid",
              "Merchant: MC1",
              "Currency: GBP (supported)",
            ]);
          });
        },
      );
    });
  });

  it("logs activity when SumUp credentials are configured", async () => {
    await adminFormPost("/admin/settings/sumup", {
      sumupApiKey: "sk_test_log",
      sumupMerchantCode: "MC_log",
    });

    const logs = await getAllActivityLog();
    expect(
      logs.some((l) => l.message.includes("SumUp credentials updated")),
    ).toBe(true);
  });
});
