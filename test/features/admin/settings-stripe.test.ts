import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import type { StripeConnectionTestResult } from "#shared/stripe/endpoints.ts";
import { stripeApi } from "#shared/stripe.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import {
  expectFlash,
  expectFormError,
} from "#test-utils/assertions/redirect.ts";
import {
  assertJson,
  expectHtml,
  expectSeeOther,
  redirectFormId,
} from "#test-utils/assertions.ts";
import { withMocks } from "#test-utils/mocks.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import {
  activateStripe,
  describeAdminSettings,
  settingsFormDraft,
  withSuccessfulStripeWebhook,
} from "#test-utils/settings.ts";

describeAdminSettings(() => {
  const stubWebhookAndPostStripe = async (
    secretKey: string,
    body: (response: Response) => Promise<void>,
  ): Promise<void> =>
    withSuccessfulStripeWebhook(async () => {
      const { response } = await adminFormPost("/admin/settings/stripe", {
        stripeSecretKey: secretKey,
      });
      await body(response);
    });

  const postStripeTest = async (
    stubResult: StripeConnectionTestResult,
    assertions: (json: { lines: string[]; ok: boolean }) => void,
  ): Promise<void> =>
    withMocks(
      () =>
        stub(stripeApi, "testStripeConnection", () =>
          Promise.resolve(stubResult),
        ),
      async () => {
        const { response } = await adminFormPost("/admin/settings/stripe/test");
        expect(response.headers.get("content-type")).toBe(
          "application/json; charset=utf-8",
        );
        await assertJson(Promise.resolve(response), 200, assertions);
      },
    );

  const expectStripeModeBadge = (
    response: Response,
    mode: "test" | "live",
  ): Promise<string> => {
    const copy =
      mode === "test"
        ? ["Test mode:", "No real charges will be made"]
        : ["Live mode:", "Payments will be charged for real"];
    return expectHtml(response, { contains: copy });
  };

  describe("POST /admin/settings/stripe", () => {
    /** Keys the Stripe check refuses on format alone: a plain secret with a
     *  broken body and a restricted key. */
    for (const [name, key] of [
      ["rejects invalid stripe key format", "invalid_key_123"],
      ["rejects restricted key format", "rk_test_abc123"],
    ] as const) {
      it(name, async () => {
        await settings.update.paymentProvider("stripe");
        const { response } = await adminFormPost("/admin/settings/stripe", {
          stripeSecretKey: key,
        });
        await expectFormError(response, "Invalid Stripe key format");
      });
    }

    it("updates Stripe key successfully", async () => {
      await stubWebhookAndPostStripe(
        "sk_test_new_key_123",
        async (response) => {
          expectSeeOther(response, "/admin/settings");
          expect(redirectFormId(response)).toBe("settings-stripe");
          expectFlash(response, expect.stringContaining("Stripe key updated"));
          expectFlash(response, expect.stringContaining("webhook configured"));
          expect(settings.stripe.webhookSecret).toBe("whsec_test_secret");
          expect(settings.stripe.webhookEndpointId).toBe("we_test_123");
        },
      );
    });

    it("keeps the first Stripe key when an older tab submits another", async () => {
      const path = "/admin/settings/stripe";
      const page = "/admin/settings/payment";
      await settings.update.paymentProvider("stripe");
      const opened = await adminGet(page);
      const original = settingsFormDraft(await opened.text(), path);
      await withSuccessfulStripeWebhook(async () => {
        const submit = (stripeSecretKey: string) =>
          adminFormPost(path, { ...original, stripeSecretKey });
        const first = await submit("sk_test_first");
        expect(first.response.status).toBe(303);
        const stale = await submit("sk_test_second");
        const html = await expectFormError(
          stale.response,
          t("error.settings_changed"),
          409,
        );
        expect(settingsFormDraft(html, path, page).settingsVersion).toBe(
          original.settingsVersion,
        );
        expect(html).not.toContain("sk_test_first");
        expect(html).not.toContain("sk_test_second");
        expect(settings.stripe.secretKey).toBe("sk_test_first");
      });
    });

    it("settings page shows Stripe is not configured initially", async () => {
      await settings.update.paymentProvider("stripe");
      await expectHtml(await adminGet("/admin/settings/payment"), {
        contains: [
          "No Stripe credentials are saved",
          "Enter them below to take payments with Stripe",
          "/admin/guide#payment-setup",
        ],
        notContains: ["stripe-test-btn"],
        status: 200,
      });
    });

    it("settings page shows Stripe is configured after setting key", async () => {
      await stubWebhookAndPostStripe("sk_test_configured", async () => {
        await expectHtml(await adminGet("/admin/settings/payment"), {
          contains: [
            "Your Stripe credentials are saved",
            "stripe-test-btn",
            "Test connection",
          ],
        });
      });
    });

    it("settings page shows test mode badge for sk_test_ key", async () => {
      await stubWebhookAndPostStripe("sk_test_mode_check", async () => {
        await expectStripeModeBadge(
          await adminGet("/admin/settings/payment"),
          "test",
        );
      });
    });

    it("settings page shows live mode badge for sk_live_ key", async () => {
      await stubWebhookAndPostStripe("sk_live_mode_check", async () => {
        await expectStripeModeBadge(
          await adminGet("/admin/settings/payment"),
          "live",
        );
      });
    });

    it("backfills mode indicator when key exists but mode was never stored", async () => {
      // Simulate pre-sentinel setup: key stored directly without mode
      await settings.update.stripe.secretKey("sk_test_backfill");
      await settings.update.paymentProvider("stripe");

      await expectStripeModeBadge(
        await adminGet("/admin/settings/payment"),
        "test",
      );
    });
  });

  describe("POST /admin/settings/stripe/test", () => {
    it("returns JSON lines when API key is not configured", async () => {
      await postStripeTest(
        {
          apiKey: { error: "No Stripe secret key configured", valid: false },
          ok: false,
          webhooks: [],
        },
        (json) => {
          expect(json.ok).toBe(false);
          expect(json.lines).toEqual([
            "API Key: Invalid - No Stripe secret key configured",
            "Webhooks: None configured",
          ]);
        },
      );
    });

    it("returns success when API key and webhooks are valid", async () => {
      await postStripeTest(
        {
          apiKey: { mode: "test", valid: true },
          ok: true,
          ownEndpointId: "we_test_123",
          webhooks: [
            {
              enabledEvents: ["checkout.session.completed"],
              endpointId: "we_test_123",
              status: "enabled",
              url: "https://example.com/payment/webhook",
            },
          ],
        },
        (json) => {
          expect(json.ok).toBe(true);
          expect(json.lines).toEqual([
            "API Key: Valid (test mode)",
            "Webhooks: 1 endpoint(s)",
            "  enabled - https://example.com/payment/webhook (tickets)",
            "  Events: checkout.session.completed",
          ]);
        },
      );
    });

    it("returns partial failure when API key valid but no webhooks", async () => {
      await postStripeTest(
        {
          apiKey: { mode: "test", valid: true },
          ok: false,
          webhooks: [],
        },
        (json) => {
          expect(json.ok).toBe(false);
          expect(json.lines).toEqual([
            "API Key: Valid (test mode)",
            "Webhooks: None configured",
          ]);
        },
      );
    });
  });

  describe("POST /admin/settings/stripe (webhook setup failure)", () => {
    it("can retry the same revision after Stripe refuses the webhook", async () => {
      const path = "/admin/settings/stripe";
      await settings.update.paymentProvider("stripe");
      await settings.loadKeys([]);
      const settingsVersion = String(settings.version);
      const stripeSecretKey = "sk_test_webhook_fail";
      const fields = { settingsVersion, stripeSecretKey };
      {
        using _setup = stub(stripeApi, "setupWebhookEndpoint", () =>
          Promise.resolve({ success: false }),
        );
        const { response } = await adminFormPost(path, fields);
        const html = await expectFormError(response, "Stripe webhook", 502);
        expect(html).not.toContain(stripeSecretKey);
        expect(settingsFormDraft(html, path)).toMatchObject({
          settingsVersion,
          stripeSecretKey: "",
        });
      }
      await withSuccessfulStripeWebhook(async () => {
        const { response } = await adminFormPost(path, fields);
        expect(response.status).toBe(303);
        expect(settings.stripe.secretKey).toBe(stripeSecretKey);
      });
    });

    it("surfaces cleanup failure after saving all new credentials", async () => {
      await activateStripe("whsec_old", "we_old", "sk_test_old_key");
      await settings.update.paymentProvider("square");

      await withMocks(
        () => ({
          cleanupStub: stub(stripeApi, "cleanupOldWebhookEndpoints", () =>
            Promise.reject(new Error("Stripe cleanup failed")),
          ),
          setupStub: stub(stripeApi, "setupWebhookEndpoint", () =>
            Promise.resolve({
              endpointId: "we_new",
              secret: "whsec_new",
              success: true,
            }),
          ),
        }),
        async () => {
          await expect(
            adminFormPost("/admin/settings/stripe", {
              stripeSecretKey: "sk_test_new_key",
            }),
          ).rejects.toThrow("Stripe cleanup failed");
          expect(settings.stripe.secretKey).toBe("sk_test_new_key");
          expect(settings.stripe.webhookEndpointId).toBe("we_new");
          expect(settings.stripe.webhookSecret).toBe("whsec_new");
          expect(settings.paymentProvider).toBe("square");
        },
      );
    });

    const rotationCases = [
      {
        cleanup: [
          ["sk_test_old_key", null, null, ["we_old"]],
          [
            "sk_test_new_key",
            "https://localhost/payment/webhook",
            "we_new",
            [],
          ],
        ],
        existingEndpointId: "we_old",
        name: "keeps the recorded endpoint during a key-rotation limit retry",
        newKey: "sk_test_new_key",
        oldKey: "sk_test_old_key",
      },
      {
        cleanup: [
          [
            "sk_test_same_key",
            "https://localhost/payment/webhook",
            "we_new",
            ["we_old"],
          ],
        ],
        existingEndpointId: "we_old",
        name: "cleans a replaced endpoint once when the key is unchanged",
        newKey: "sk_test_same_key",
        oldKey: "sk_test_same_key",
      },
    ];

    for (const entry of rotationCases) {
      it(entry.name, async () => {
        await activateStripe("whsec_old", "we_old", entry.oldKey);
        await withMocks(
          () => ({
            cleanup: stub(stripeApi, "cleanupOldWebhookEndpoints", () =>
              Promise.resolve(),
            ),
            setup: stub(stripeApi, "setupWebhookEndpoint", () =>
              Promise.resolve({
                endpointId: "we_new",
                secret: "whsec_new",
                success: true,
              }),
            ),
          }),
          async ({ cleanup, setup }) => {
            await adminFormPost("/admin/settings/stripe", {
              stripeSecretKey: entry.newKey,
            });
            expect(setup.calls[0]?.args).toEqual([
              entry.newKey,
              "https://localhost/payment/webhook",
              entry.existingEndpointId,
            ]);
            expect(cleanup.calls.map(({ args }) => args)).toEqual(
              entry.cleanup,
            );
          },
        );
      });
    }
  });

  it("logs activity when Stripe key is configured", async () => {
    await stubWebhookAndPostStripe("sk_test_log_key", async () => {
      const logs = await getAllActivityLog();
      expect(
        logs.some((l) => l.message.includes("Stripe key configured")),
      ).toBe(true);
    });
  });
});
