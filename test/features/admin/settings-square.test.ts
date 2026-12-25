import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import { squareApi } from "#shared/square/api.ts";
import type { SquareConnectionTestResult } from "#shared/square/connection.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import {
  expectErrorFlash,
  expectFlash,
  followRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import {
  assertJson,
  expectHtmlResponse,
  expectIncludesAll,
  redirectFormId,
} from "#test-utils/assertions.ts";
import { withMocks } from "#test-utils/mocks.ts";
import { adminFormPost, adminGet, testCookie } from "#test-utils/session.ts";
import { describeAdminSettings } from "#test-utils/settings.ts";

describeAdminSettings(() => {
  describe("POST /admin/settings/square", () => {
    afterEach(() => {
      setDemoModeForTest(false);
    });

    it("refuses configuration in demo mode", async () => {
      setDemoModeForTest(true);
      const { response } = await adminFormPost("/admin/settings/square", {
        squareAccessToken: "EAAAl_test_123",
        squareLocationId: "L_test_123",
      });
      expect(response.status).toBe(302);
      expectFlash(response, expect.stringContaining("demo mode"), false);
      // The refused save must store nothing.
      expect(settings.square.hasToken).toBe(false);
      expect(settings.square.locationId).toBe("");
    });

    it("rejects missing square access token", async () => {
      const { response } = await adminFormPost("/admin/settings/square", {
        squareAccessToken: "",
        squareLocationId: "L_test_123",
      });
      expect(response.status).toBe(302);
      expectFlash(response, expect.stringContaining("required"), false);
    });

    it("rejects missing location ID", async () => {
      const { response } = await adminFormPost("/admin/settings/square", {
        squareAccessToken: "EAAAl_test_123",
        squareLocationId: "",
      });
      expect(response.status).toBe(302);
      expectFlash(response, expect.stringContaining("required"), false);
    });

    it("updates Square credentials successfully", async () => {
      const { response } = await adminFormPost("/admin/settings/square", {
        squareAccessToken: "EAAAl_test_new",
        squareLocationId: "L_test_456",
      });

      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Square credentials updated"),
      );
      // Flash anchors back to the Square credentials form — the exact form id,
      // not a prefix of settings-square-webhook.
      expect(redirectFormId(response)).toBe("settings-square");
    });

    it("persists production mode when the sandbox checkbox is omitted", async () => {
      await adminFormPost("/admin/settings/square", {
        squareAccessToken: "EAAAl_test_new",
        squareLocationId: "L_test_456",
      });

      // An unchecked checkbox sends nothing, and nothing must mean production.
      expect(settings.square.sandbox).toBe(false);
    });

    it("persists sandbox mode when the sandbox checkbox is checked", async () => {
      const { response } = await adminFormPost("/admin/settings/square", {
        squareAccessToken: "EAAAl_test_new",
        squareLocationId: "L_test_456",
        squareSandbox: "on",
      });

      expect(response.status).toBe(302);
      // The checkbox ("on") must be stored as sandbox=true, not just accepted.
      expect(settings.square.sandbox).toBe(true);
    });

    it("rejects an access token that looks like an application ID", async () => {
      const { response } = await adminFormPost("/admin/settings/square", {
        squareAccessToken: "sq0idp-EXAMPLE",
        squareLocationId: "L_test_456",
      });
      expectErrorFlash(response, "application ID or secret");
    });

    it("never shows a credential pasted into Location ID", async () => {
      await settings.update.paymentProvider("square");
      for (const squareLocationId of ["sq0csp-EXAMPLE", "EAAA_wrong_field"]) {
        const { response } = await adminFormPost("/admin/settings/square", {
          squareAccessToken: "EAAAl_test_new",
          squareLocationId,
          squareSandbox: "on",
        });
        expectErrorFlash(response, "not a Location ID");
        const html = await (
          await followRedirectWithFlash(
            response,
            handleRequest,
            await testCookie(),
          )
        ).text();
        expect(html).not.toContain(squareLocationId);
        expect(html).not.toContain("EAAAl_test_new");
        const checkbox =
          html.match(/<input[^>]*name="squareSandbox"[^>]*>/)?.[0] ?? "";
        assertStringIncludes(checkbox, "checked");
        expect(settings.square.locationId).toBe("");
      }
    });

    it("rejects the masked sentinel when no Square access token is saved", async () => {
      const { response } = await adminFormPost("/admin/settings/square", {
        squareAccessToken: MASK_SENTINEL,
        squareLocationId: "L_test_123",
      });
      expectErrorFlash(response, "Square access token is required.");
      expect(settings.square.hasToken).toBe(false);
      expect(settings.square.locationId).toBe("");
    });

    it("requires a fresh access token when switching between live and sandbox mode", async () => {
      await adminFormPost("/admin/settings/square", {
        squareAccessToken: "EAAAl_live_1",
        squareLocationId: "L_live_1",
      });

      const sameMode = await adminFormPost("/admin/settings/square", {
        squareAccessToken: MASK_SENTINEL,
        squareLocationId: "L_live_2",
      });
      expectFlash(
        sameMode.response,
        expect.stringContaining("Square credentials updated"),
      );
      expect(settings.square.locationId).toBe("L_live_2");
      expect(settings.square.sandbox).toBe(false);

      const toSandboxBlocked = await adminFormPost("/admin/settings/square", {
        squareAccessToken: MASK_SENTINEL,
        squareLocationId: "L_sandbox_1",
        squareSandbox: "on",
      });
      expectErrorFlash(
        toSandboxBlocked.response,
        "Live and Sandbox modes use different access tokens",
      );
      expect(settings.square.sandbox).toBe(false);
      expect(settings.square.locationId).toBe("L_live_2");

      const toSandbox = await adminFormPost("/admin/settings/square", {
        squareAccessToken: "EAAAl_sandbox_1",
        squareLocationId: "L_sandbox_1",
        squareSandbox: "on",
      });
      expectFlash(
        toSandbox.response,
        expect.stringContaining("Square credentials updated"),
      );
      expect(settings.square.sandbox).toBe(true);

      const toLiveBlocked = await adminFormPost("/admin/settings/square", {
        squareAccessToken: MASK_SENTINEL,
        squareLocationId: "L_live_3",
      });
      expectErrorFlash(
        toLiveBlocked.response,
        "Live and Sandbox modes use different access tokens",
      );
      expect(settings.square.sandbox).toBe(true);
      expect(settings.square.locationId).toBe("L_sandbox_1");
    });

    it("settings page shows Square is not configured initially", async () => {
      await settings.update.paymentProvider("square");
      const response = await adminGet("/admin/settings/payment");
      const html = await response.text();
      expect(response.status).toBe(200);
      assertStringIncludes(html, "No Square credentials are saved");
      assert(!html.includes("square-test-btn"));
    });

    it("settings page shows Square is configured after setting token", async () => {
      // Set the Square credentials
      await adminFormPost("/admin/settings/square", {
        squareAccessToken: "EAAAl_test_configured",
        squareLocationId: "L_test_configured",
      });

      // Check the settings page shows it's configured
      const response = await adminGet("/admin/settings/payment");
      const html = await response.text();
      expectIncludesAll(html, [
        "Your Square credentials are saved",
        "square-test-btn",
        "Test connection",
      ]);
    });
  });

  describe("POST /admin/settings/square-webhook", () => {
    it("rejects missing webhook signature key", async () => {
      const { response } = await adminFormPost(
        "/admin/settings/square-webhook",
        { squareWebhookSignatureKey: "" },
      );
      expect(response.status).toBe(302);
      expectFlash(response, expect.stringContaining("required"), false);
    });

    it("updates Square webhook key successfully", async () => {
      const { response } = await adminFormPost(
        "/admin/settings/square-webhook",
        { squareWebhookSignatureKey: "sig_key_new" },
      );

      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Square webhook signature key updated"),
      );
      // Flash anchors back to the webhook form — the exact form id.
      expect(redirectFormId(response)).toBe("settings-square-webhook");
      expect(settings.square.webhookSignatureKey).toBe("sig_key_new");
    });

    it("rejects a signature key that looks like an application ID", async () => {
      const { response } = await adminFormPost(
        "/admin/settings/square-webhook",
        { squareWebhookSignatureKey: "sq0idp-EXAMPLE" },
      );
      expectErrorFlash(response, "not a webhook signature key");
    });
  });

  describe("POST /admin/settings/square/test", () => {
    const connectionTestCases: ReadonlyArray<{
      expected: string[];
      mockResult: SquareConnectionTestResult;
      name: string;
    }> = [
      {
        expected: [
          "Access Token: Invalid - No Square access token configured",
          "Location: Not configured",
          "Webhook: Not configured",
        ],
        mockResult: {
          accessToken: {
            error: "No Square access token configured",
            valid: false,
          },
          location: { configured: false },
          ok: false,
          webhook: { configured: false },
        },
        name: "returns the lines when access token is not configured",
      },
      {
        expected: [
          "Access Token: Valid (sandbox mode)",
          "Location: Test Location (ACTIVE)",
          "Webhook: Signature key configured",
        ],
        mockResult: {
          accessToken: { mode: "sandbox", valid: true },
          location: {
            configured: true,
            locationId: "L_test_123",
            name: "Test Location",
            status: "ACTIVE",
          },
          ok: true,
          webhook: { configured: true },
        },
        name: "returns success when all checks pass",
      },
      {
        expected: [
          "Access Token: Valid (sandbox mode)",
          "Location: Not configured - No location ID configured",
          "Webhook: Signature key configured",
        ],
        mockResult: {
          accessToken: { mode: "sandbox", valid: true },
          location: {
            configured: false,
            error: "No location ID configured",
          },
          ok: false,
          webhook: { configured: true },
        },
        name: "returns partial failure when token valid but location missing",
      },
    ];

    for (const tc of connectionTestCases) {
      it(tc.name, async () => {
        await withMocks(
          () =>
            stub(squareApi, "testSquareConnection", () =>
              Promise.resolve(tc.mockResult),
            ),
          async () => {
            const { response } = await adminFormPost(
              "/admin/settings/square/test",
            );
            expect(response.headers.get("content-type")).toBe(
              "application/json; charset=utf-8",
            );
            await assertJson(Promise.resolve(response), 200, (json) =>
              expect(json.lines).toEqual(tc.expected),
            );
          },
        );
      });
    }
  });

  describe("templates/admin/settings.tsx (Square webhook coverage)", () => {
    it("settings page shows Square webhook config when square provider set", async () => {
      await settings.update.paymentProvider("square");
      await settings.update.square.accessToken("EAAAl_test_123");

      const response = await handleRequest(
        new Request("http://localhost/admin/settings/payment", {
          headers: {
            cookie: await testCookie(),
            host: "localhost",
          },
        }),
      );
      await expectHtmlResponse(response, 200, "webhook", "full setup guide");
    });

    it("settings page shows Square webhook configured message", async () => {
      await settings.update.paymentProvider("square");
      await settings.update.square.accessToken("EAAAl_test_123");
      await settings.update.square.webhookSignatureKey("sig_key_test");

      const response = await handleRequest(
        new Request("http://localhost/admin/settings/payment", {
          headers: {
            cookie: await testCookie(),
            host: "localhost",
          },
        }),
      );
      await expectHtmlResponse(response, 200, "currently configured");
    });
  });

  it("logs activity when Square credentials are configured", async () => {
    await adminFormPost("/admin/settings/square", {
      squareAccessToken: "EAAAl_test_log",
      squareLocationId: "L_test_log",
    });

    const logs = await getAllActivityLog();
    expect(
      logs.some((l) => l.message.includes("Square credentials updated")),
    ).toBe(true);
  });

  it("logs activity when Square webhook key is configured", async () => {
    await adminFormPost("/admin/settings/square-webhook", {
      squareWebhookSignatureKey: "sig_key_log",
    });

    const logs = await getAllActivityLog();
    expect(
      logs.some((l) =>
        l.message.includes("Square webhook signature key configured"),
      ),
    ).toBe(true);
  });
});
