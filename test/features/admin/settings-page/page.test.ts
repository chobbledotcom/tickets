import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import type { SettingsGroupKey } from "#shared/admin-surface/settings-groups.ts";
import type { bunnyCdnApi } from "#shared/bunny-cdn.ts";
import { buildFlashCookie } from "#shared/cookies.ts";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import {
  expectHtml,
  expectHtmlResponse,
  expectIncludesAll,
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { awaitTestRequest, withMockBunnyCdnApi } from "#test-utils/mocks.ts";
import { secureAdminCookie, secureAdminGet } from "#test-utils/secure-admin.ts";
import { adminGet, testCookie } from "#test-utils/session.ts";

const themePath = (theme: SettingsGroupKey): string =>
  `/admin/settings?theme=${theme}`;

describeWithEnv("server (admin settings)", { db: true }, () => {
  afterEach(() => {
    setDemoModeForTest(false);
  });

  const expectSettingsFormFlash = async (
    path: string,
    formId: string,
    flashMessage: string,
    opts: { contains?: string[]; notContains?: string[] } = {},
  ): Promise<string> => {
    const separator = path.includes("?") ? "&" : "?";
    const response = await awaitTestRequest(
      `${path}${separator}form=${formId}&flash=${FLASH_TEST_ID}`,
      {
        cookie: `${await testCookie()}; ${flashCookieHeader(flashMessage)}`,
      },
    );
    return expectHtml(response, opts);
  };

  const advancedPageWithResult = async (result: string): Promise<string> => {
    const flashCookie = buildFlashCookie(
      FLASH_TEST_ID,
      "Subdomain available",
      true,
      result,
    ).split(";")[0]!;
    const response = await awaitTestRequest(
      `${themePath("address")}&flash=${FLASH_TEST_ID}`,
      { cookie: `${await testCookie()}; ${flashCookie}` },
    );
    expect(response.status).toBe(200);
    return await response.text();
  };

  const withCdnHostname = async (
    result: Awaited<ReturnType<typeof bunnyCdnApi.getCdnHostname>>,
    body: () => Promise<void>,
  ): Promise<void> => {
    using _env = withEnv({
      BUNNY_API_KEY: "bunny-key",
      BUNNY_SCRIPT_ID: "script-id",
    });
    await withMockBunnyCdnApi(
      { getCdnHostname: () => Promise.resolve(result) },
      body,
    );
  };

  describe("GET /admin/settings", () => {
    it("shows the settings index when authenticated", async () => {
      const response = await adminGet("/admin/settings");
      await expectHtmlResponse(
        response,
        200,
        "Settings",
        "Choose a group to change its settings.",
      );
    });

    it("shows settings theme links", async () => {
      const response = await adminGet("/admin/settings");
      const html = await response.text();
      expectIncludesAll(html, [
        'href="/admin/settings?theme=offerings"',
        'href="/admin/settings?theme=money"',
        'href="/admin/settings?theme=messages"',
        'href="/admin/settings?theme=bookings"',
        'href="/admin/settings?theme=look"',
        'href="/admin/settings?theme=address"',
        'href="/admin/settings?theme=admin"',
        'href="/admin/settings?theme=care"',
      ]);
      assertStringIncludes(
        html,
        '<a href="/admin/settings?theme=offerings">Site Configuration</a>',
      );
      for (const href of [
        "/admin/privacy",
        "/admin/backup",
        "/admin/debug",
        "/admin/listing-defaults",
        "/admin/settings/statuses",
      ]) {
        assert(!html.includes(`href="${href}"`), href);
      }
    });

    it("moves an endpoint form reply to its theme page", async () => {
      const response = await adminGet("/admin/settings?form=settings-stripe");
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        "/admin/settings?theme=money&form=settings-stripe",
      );
    });

    it("moves the password reply to the care page", async () => {
      const response = await adminGet("/admin/settings?form=settings-password");
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        "/admin/settings?theme=care&form=settings-password",
      );
    });

    it("shows the settings index for an unknown form reply", async () => {
      const response = await adminGet("/admin/settings?form=unknown");
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(
        "Choose a group to change its settings.",
      );
    });

    it("does not render the country form (locale is write-once, set at /setup)", async () => {
      const response = await adminGet("/admin/settings");
      const html = await response.text();
      // Country/locale can only be set during setup, then changed by an admin
      // editing the database — there is no editor on the settings page.
      assert(!html.includes('id="settings-country"'));
      assert(!html.includes("/admin/settings/country"));
    });
  });

  describe("GET /admin/settings?theme=...", () => {
    it("selects the exact empty payment state", async () => {
      const html = await (await adminGet(themePath("money"))).text();
      expect(html).toMatch(
        /<input checked name="paymentProvider" type="radio" value="none">/,
      );
      assertStringIncludes(html, "None (payments disabled)");
    });

    it("shows that an empty Square webhook key is not configured", async () => {
      await settings.update.paymentProvider("square");
      await settings.update.square.accessToken("square-token");

      const html = await (await adminGet(themePath("money"))).text();

      assertStringIncludes(
        html,
        "No webhook signature key is configured. Follow the steps above to set one up.",
      );
      assert(
        !html.includes("A webhook signature key is currently configured."),
      );
    });

    it("shows a flash with no form target as a page-level banner", async () => {
      const response = await awaitTestRequest(
        `/admin/settings?flash=${FLASH_TEST_ID}`,
        {
          cookie: `${await testCookie()}; ${flashCookieHeader(
            "Test success message",
          )}`,
        },
      );
      const html = await response.text();
      // With no ?form= target, no CsrfForm claims the flash, so the Layout
      // backstop renders it — surfacing it rather than the old behavior of
      // silently swallowing an unattributed flash.
      expectIncludesAll(html, ['class="success"', "Test success message"]);
    });

    it("displays success message on the matching form when form param is provided", async () => {
      const html = await expectSettingsFormFlash(
        themePath("messages"),
        "settings-business-email",
        "Business email updated",
        {
          contains: ['id="settings-business-email"', "Business email updated"],
        },
      );
      // The success message should be inside the form, not as a global banner
      const formMatch = html.match(
        /id="settings-business-email"[\s\S]*?<\/form>/,
      );
      assertStringIncludes(formMatch![0], "Business email updated");
    });

    it("does not show success on non-matching forms", async () => {
      const flashMessage = "Business email updated";
      const targetFormId = "settings-business-email";
      const html = await expectSettingsFormFlash(
        themePath("messages"),
        targetFormId,
        flashMessage,
      );
      // The flash belongs to the form the ?form= parameter names. Every other
      // form on the page must stay free of it, and it must render exactly
      // once, so the page banner does not repeat it.
      const formIds = [...html.matchAll(/<form\b[^>]*\sid="([^"]+)"/g)].map(
        (tag) => tag[1],
      );
      const otherFormIds = formIds.filter((id) => id !== targetFormId);
      expect(otherFormIds.length).toBeGreaterThan(0);
      for (const id of otherFormIds) {
        const start = html.indexOf(`id="${id}"`);
        const close = html.indexOf("</form>", start);
        assert(close !== -1, `The ${id} form does not close on the page.`);
        const formHtml = html.slice(start, close + "</form>".length);
        assert(
          !formHtml.includes(flashMessage),
          `The ${id} form shows the success message meant for the ${targetFormId} form.`,
        );
      }
      expect(html.split(flashMessage).length - 1).toBe(1);
    });

    it("each settings form has an id attribute", async () => {
      const cases: readonly (readonly [SettingsGroupKey, string])[] = [
        ["messages", 'id="settings-business-email"'],
        ["money", 'id="settings-payment-provider"'],
        ["address", 'id="settings-embed-hosts"'],
        ["money", 'id="settings-terms"'],
        ["care", 'id="settings-password"'],
        ["look", 'id="settings-theme"'],
      ];
      for (const [theme, id] of cases) {
        const html = await (await adminGet(themePath(theme))).text();
        assertStringIncludes(html, id, theme);
      }
    });
  });

  describe("GET /admin/settings-advanced", () => {
    it("redirects the old advanced page to the settings index", async () => {
      const response = await adminGet("/admin/settings-advanced");
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/admin/settings");
    });

    it("moves an old advanced form reply to its theme page", async () => {
      const response = await adminGet(
        "/admin/settings-advanced?form=settings-theme",
      );
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        "/admin/settings?theme=look&form=settings-theme",
      );
    });

    it("sends an unknown old form reply to the settings index", async () => {
      const response = await adminGet("/admin/settings-advanced?form=unknown");
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/admin/settings");
    });

    it("shows the address theme when authenticated", async () => {
      const response = await adminGet(themePath("address"));
      await expectHtmlResponse(
        response,
        200,
        "Web Address and Reach",
        "Public API",
      );
    });

    it("the email variable table describes every variable", async () => {
      const html = await (await adminGet(themePath("messages"))).text();

      // Rendering the page reads every row, and a missing key throws there, so
      // a 200 with this wording is proof the whole table resolved.
      expectIncludesAll(html, [
        "Link to view the order",
        "Picks the singular or plural word for a number",
      ]);
    });

    it("shows exact empty host settings and scheduled-key state", async () => {
      using _env = withEnv({
        APPLE_WALLET_PASS_TYPE_ID: undefined,
        BUNNY_API_KEY: undefined,
        BUNNY_DNS_ZONE_ID: undefined,
        BUNNY_SCRIPT_ID: undefined,
        GOOGLE_WALLET_ISSUER_ID: undefined,
        HOST_EMAIL_PROVIDER: undefined,
        SCHEDULED_TASK_KEY: undefined,
      });
      settings.appleWallet.setHostConfigForTest(null);
      settings.googleWallet.setHostConfigForTest(null);
      try {
        const messages = await (await adminGet(themePath("messages"))).text();
        expectIncludesAll(messages, [">None (disabled)</option>"]);
        assert(!messages.includes("Currently using:"));

        const care = await (await adminGet(themePath("care"))).text();
        expectIncludesAll(care, [
          "No scheduled maintenance key is set on this site.",
        ]);
      } finally {
        settings.appleWallet.resetHostConfig();
        settings.googleWallet.resetHostConfig();
      }
    });

    it("shows the exact configured wallet host labels", async () => {
      settings.appleWallet.setHostConfigForTest({
        passTypeId: "pass.com.host.tickets",
        signingCert: "cert-data",
        signingKey: "key-data",
        teamId: "HOSTTEAM01",
        wwdrCert: "wwdr-data",
      });
      settings.googleWallet.setHostConfigForTest({
        issuerId: "3388000000012345678",
        serviceAccountEmail: "wallet@example.com",
        serviceAccountKey: "key-data",
      });
      try {
        const html = await (await adminGet(themePath("messages"))).text();
        expectIncludesAll(html, [
          "Currently using: Host env (pass.com.host.tickets).",
          "Currently using: Host env (3388000000012345678).",
        ]);
      } finally {
        settings.appleWallet.resetHostConfig();
        settings.googleWallet.resetHostConfig();
      }
    });

    it("shows the exact DNS suffix without a pending preview", async () => {
      using _env = withEnv({
        BUNNY_API_KEY: "bunny-key",
        BUNNY_DNS_SUBDOMAIN_SUFFIX: ".tickets.test",
        BUNNY_DNS_ZONE_ID: "zone-id",
        BUNNY_SCRIPT_ID: undefined,
      });

      const html = await (await adminGet(themePath("address"))).text();

      assertStringIncludes(html, '<span class="muted">.tickets.test</span>');
      // No pending preview: the hidden subdomain input only appears after a
      // successful check.
      assert(!html.includes('<input name="subdomain" type="hidden"'));
    });

    it("splits an exact subdomain preview from its full domain", async () => {
      using _env = withEnv({
        BUNNY_API_KEY: "bunny-key",
        BUNNY_DNS_SUBDOMAIN_SUFFIX: ".tickets.test",
        BUNNY_DNS_ZONE_ID: "zone-id",
        BUNNY_SCRIPT_ID: undefined,
      });

      const html = await advancedPageWithResult(
        "my-site\nmy-site.tickets.test",
      );

      expectIncludesAll(html, [
        "<strong>my-site.tickets.test</strong>",
        '<input name="subdomain" type="hidden" value="my-site">',
      ]);
    });

    it("uses an empty full domain when a preview result has one line", async () => {
      using _env = withEnv({
        BUNNY_API_KEY: "bunny-key",
        BUNNY_DNS_ZONE_ID: "zone-id",
        BUNNY_SCRIPT_ID: undefined,
      });

      const html = await advancedPageWithResult("my-site");

      expectIncludesAll(html, [
        "<strong></strong>",
        '<input name="subdomain" type="hidden" value="my-site">',
      ]);
    });

    it("shows an unvalidated custom domain and exact empty CDN target", () =>
      withCdnHostname({ error: "unavailable", ok: false }, async () => {
        await settings.update.customDomain("tickets.example.com");

        const html = await (await adminGet(themePath("address"))).text();

        expectIncludesAll(html, [
          "Your custom domain is not yet validated.",
          "<strong>Value:</strong> <code></code>",
        ]);
        assert(!html.includes("Last validated:"));
      }));

    it("shows the exact validated custom domain and CDN target", () =>
      withCdnHostname({ hostname: "site.b-cdn.net", ok: true }, async () => {
        const cookie = await secureAdminCookie();
        await settings.update.customDomain("tickets.example.com");
        await settings.update.customDomainLastValidated();
        const validatedAt = settings.customDomainLastValidated;

        const response = await secureAdminGet(
          themePath("address"),
          "tickets.example.com",
          cookie,
        );
        const html = await response.text();

        expect(response.status).toBe(200);
        expectIncludesAll(html, [
          "<code>tickets.example.com</code>",
          "<strong>Value:</strong> <code>site.b-cdn.net</code>",
          `Last validated: ${validatedAt}`,
        ]);
      }));

    it("keeps an empty custom domain empty when Bunny CDN is configured", () =>
      withCdnHostname({ hostname: "site.b-cdn.net", ok: true }, async () => {
        const html = await (await adminGet(themePath("address"))).text();

        assert(!html.includes("Your custom domain is not yet validated."));
        assert(!html.includes("Last validated:"));
      }));

    it("shows warning about careful changes", async () => {
      const response = await adminGet(themePath("money"));
      const html = await response.text();
      assertStringIncludes(html, "Be careful changing settings on this page");
    });

    it("renders the money theme with a payment provider configured", async () => {
      await settings.update.paymentProvider("square");
      const response = await adminGet(themePath("money"));
      await expectHtmlResponse(response, 200, "Money and Checkout");
    });

    it("shows the settings link", async () => {
      const response = await adminGet(themePath("money"));
      const html = await response.text();
      expectIncludesAll(html, ['href="/admin/settings"', "Settings"]);
    });

    it("each advanced settings form has an id attribute", async () => {
      const address = await (await adminGet(themePath("address"))).text();
      expectIncludesAll(address, ['id="settings-show-public-api"']);

      const messages = await (await adminGet(themePath("messages"))).text();
      expectIncludesAll(messages, [
        'id="settings-apple-wallet"',
        'id="settings-email-tpl-confirmation"',
        'id="settings-email-tpl-admin"',
        'id="settings-email"',
      ]);

      const care = await (await adminGet(themePath("care"))).text();
      expectIncludesAll(care, ['id="settings-reset-database"']);
    });

    it("shows host email label when host email is configured", async () => {
      using _env = withEnv({
        HOST_EMAIL_API_KEY: "key-123",
        HOST_EMAIL_FROM_ADDRESS: "noreply@example.com",
        HOST_EMAIL_PROVIDER: "resend",
      });
      const response = await adminGet(themePath("messages"));
      const html = await response.text();
      assertStringIncludes(html, "Host Resend (noreply@example.com)");
      assert(!html.includes("None (disabled)"));
    });

    it("displays success message on the matching form when form param is provided", async () => {
      await expectSettingsFormFlash(
        themePath("address"),
        "settings-show-public-api",
        "API enabled",
        {
          contains: ['id="settings-show-public-api"', "API enabled"],
        },
      );
    });
  });
});
