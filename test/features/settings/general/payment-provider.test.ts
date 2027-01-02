import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { getCurrentSettingsVersion, settings } from "#db/settings.ts";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { redirectFormId } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { laggingReplica } from "#test-utils/raw-db.ts";
import { adminFormPost } from "#test-utils/session.ts";

describeWithEnv("server (admin settings)", { db: true }, () => {
  afterEach(() => {
    setDemoModeForTest(false);
  });

  describe("POST /admin/settings/payment-provider (square)", () => {
    it("sets provider to square", async () => {
      const { response } = await adminFormPost(
        "/admin/settings/payment-provider",
        { paymentProvider: "square" },
      );

      expect(response.status).toBe(302);
      expectFlash(response, "Payment provider set to square");
    });
  });

  describe("POST /admin/settings/payment-provider", () => {
    it("sets payment provider to stripe", async () => {
      const { response } = await adminFormPost(
        "/admin/settings/payment-provider",
        { paymentProvider: "stripe" },
      );
      expect(response.status).toBe(302);
      expectFlash(response, "Payment provider set to stripe");
      expect(settings.paymentProvider).toBe("stripe");
      expect(redirectFormId(response)).toBe("settings-payment-provider");
    });

    it("disables payment provider with none", async () => {
      await adminFormPost("/admin/settings/payment-provider", {
        paymentProvider: "stripe",
      });
      const { response } = await adminFormPost(
        "/admin/settings/payment-provider",
        { paymentProvider: "none" },
      );
      expect(response.status).toBe(302);
      expectFlash(response, "Payment provider disabled");
      expect(settings.paymentProvider).toBeNull();
      expect(settings.paymentProviderSetting).toBe("none");
      expect(settings.lastActivePaymentProvider).toBe("stripe");
    });

    it("refuses a provider that cannot take the site currency", async () => {
      settings.setForTest({ currency: "JPY" });
      try {
        const { response } = await adminFormPost(
          "/admin/settings/payment-provider",
          { paymentProvider: "sumup" },
        );
        expect(response.status).toBe(302);
        expectFlash(
          response,
          "SumUp cannot take payments in JPY. Choose a different payment provider.",
          false,
        );
        expect(settings.paymentProvider).not.toBe("sumup");
      } finally {
        settings.clearTestOverride("currency");
      }
    });

    it("rejects invalid payment provider", async () => {
      const { response } = await adminFormPost(
        "/admin/settings/payment-provider",
        { paymentProvider: "invalid-provider" },
      );
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Invalid payment provider"),
        false,
      );
    });

    it("payment provider POST without payment_provider field uses empty fallback", async () => {
      const { response } = await adminFormPost(
        "/admin/settings/payment-provider",
      );
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Invalid payment provider"),
        false,
      );
    });

    it("requires ambiguous existing payments to be recovered before enabling sales", async () => {
      await settings.update.stripe.secretKey("sk_test_ambiguous");
      await settings.update.square.accessToken("square-ambiguous");
      await settings.update.setPaymentProviderNone();

      const { response } = await adminFormPost(
        "/admin/settings/payment-provider",
        { paymentProvider: "stripe" },
      );

      expectFlash(
        response,
        "Choose the provider for existing payments before enabling new sales.",
        false,
      );
      expect(settings.paymentProvider).toBeNull();
    });

    it("distinguishes a busy task from a stale retry before replication", async () => {
      await settings.update.currentTask("custom-domain");
      const settingsVersion = String(await getCurrentSettingsVersion());
      const save = () =>
        adminFormPost("/admin/settings/payment-provider", {
          paymentProvider: "stripe",
          settingsVersion,
        });
      using _lag = laggingReplica();
      try {
        const { response } = await save();
        expectFlash(response, "Another task is already in progress", false);
        expect(settings.paymentProvider).toBeNull();
      } finally {
        await settings.update.currentTask("");
      }

      const retry = await save();
      expectFlash(
        retry.response,
        "Settings changed. Reload the page and try again.",
        false,
      );
      expect(settings.paymentProvider).toBeNull();
    });

    it("does not apply a provider choice from a stale settings page", async () => {
      const staleVersion = await getCurrentSettingsVersion();
      await settings.update.theme("dark");

      const { response } = await adminFormPost(
        "/admin/settings/payment-provider",
        {
          paymentProvider: "stripe",
          settingsVersion: String(staleVersion),
        },
      );

      expectFlash(
        response,
        "Settings changed. Reload the page and try again.",
        false,
      );
      expect(settings.paymentProvider).toBeNull();
    });

    it("rejects a malformed settings revision", async () => {
      const { response } = await adminFormPost(
        "/admin/settings/payment-provider",
        { paymentProvider: "stripe", settingsVersion: "not-a-number" },
      );

      expectFlash(
        response,
        "Settings changed. Reload the page and try again.",
        false,
      );
      expect(settings.paymentProvider).toBeNull();
    });

    it("recovers the provider for old payments without enabling sales", async () => {
      await settings.update.stripe.secretKey("sk_test_recovery");
      await settings.update.square.accessToken("square-recovery");
      await settings.update.setPaymentProviderNone();

      const { response } = await adminFormPost(
        "/admin/settings/payment-provider-recovery",
        { existingPaymentProvider: "stripe" },
      );

      expect(response.status).toBe(302);
      assertStringIncludes(
        response.headers.get("location") ?? "",
        "/admin/settings",
      );
      expectFlash(response, "Existing payment provider set to Stripe.");
      expect(settings.paymentProviderSetting).toBe("none");
      expect(settings.paymentProvider).toBeNull();
      expect(settings.lastActivePaymentProvider).toBe("stripe");
      expect(redirectFormId(response)).toBe(
        "settings-payment-provider-recovery",
      );

      await adminFormPost("/admin/settings/payment-provider", {
        paymentProvider: "stripe",
      });
      expect(settings.paymentProvider).toBe("stripe");
    });

    it("claims the payment-provider task lock while recovering", async () => {
      await settings.update.stripe.secretKey("sk_test_task_name");
      await settings.update.square.accessToken("square-task-name");
      await settings.update.setPaymentProviderNone();
      const claimed: string[] = [];
      const original = settings.withCurrentTask;
      settings.withCurrentTask = ((name, fn, version) => {
        claimed.push(name);
        return original(name, fn, version);
      }) as typeof settings.withCurrentTask;
      try {
        const { response } = await adminFormPost(
          "/admin/settings/payment-provider-recovery",
          { existingPaymentProvider: "stripe" },
        );

        expect(response.status).toBe(302);
        expectFlash(response, "Existing payment provider set to Stripe.");
        expect(claimed).toEqual(["payment-provider"]);
      } finally {
        settings.withCurrentTask = original;
      }
    });

    it("does not recover while another settings task runs", async () => {
      await settings.update.stripe.secretKey("sk_test_recovery");
      await settings.update.square.accessToken("square-recovery");
      await settings.update.setPaymentProviderNone();
      await settings.update.currentTask("custom-domain");
      try {
        const { response } = await adminFormPost(
          "/admin/settings/payment-provider-recovery",
          { existingPaymentProvider: "stripe" },
        );

        expectFlash(response, "Another task is already in progress", false);
        expect(settings.lastActivePaymentProvider).toBeNull();
      } finally {
        await settings.update.currentTask("");
      }
    });

    it("rejects recovery through a provider without saved credentials", async () => {
      await settings.update.stripe.secretKey("sk_test_recovery");
      await settings.update.setPaymentProviderNone();

      const { response } = await adminFormPost(
        "/admin/settings/payment-provider-recovery",
        { existingPaymentProvider: "square" },
      );

      expectFlash(response, "Choose a provider with saved credentials.", false);
      expect(settings.paymentProvider).toBeNull();
      expect(settings.lastActivePaymentProvider).toBeNull();
    });

    it("rejects a stale recovery post after sales were enabled", async () => {
      await settings.update.stripe.secretKey("sk_test_active");
      await settings.update.paymentProvider("stripe");
      await settings.update.square.accessToken("square-stale-recovery");

      const { response } = await adminFormPost(
        "/admin/settings/payment-provider-recovery",
        { existingPaymentProvider: "square" },
      );

      expectFlash(
        response,
        "Provider recovery is unavailable while new sales are on.",
        false,
      );
      expect(settings.paymentProvider).toBe("stripe");
      expect(settings.lastActivePaymentProvider).toBe("stripe");
    });
  });

  it("logs activity when payment provider is set", async () => {
    await adminFormPost("/admin/settings/payment-provider", {
      paymentProvider: "stripe",
    });

    const logs = await getAllActivityLog();
    expect(
      logs.some((l) => l.message === "Payment provider set to stripe"),
    ).toBe(true);
  });

  it("logs activity when payment provider is disabled", async () => {
    await adminFormPost("/admin/settings/payment-provider", {
      paymentProvider: "none",
    });

    const logs = await getAllActivityLog();
    expect(logs.some((l) => l.message === "Payment provider disabled")).toBe(
      true,
    );
  });
});
