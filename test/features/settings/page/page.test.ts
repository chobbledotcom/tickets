import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import type { bunnyCdnApi } from "#shared/bunny/cdn.ts";
import { buildFlashCookie } from "#shared/cookies.ts";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import {
  secureAdminCookie,
  secureAdminGet,
} from "#test/features/settings/secure-admin.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions/redirect.ts";
import {
  expectHtml,
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { withMockBunnyCdnApi } from "#test-utils/mocks.ts";
import { adminGet, testCookie } from "#test-utils/session.ts";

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
    const response = await awaitTestRequest(
      `${path}?form=${formId}&flash=${FLASH_TEST_ID}`,
      {
        cookie: `${await testCookie()}; ${flashCookieHeader(flashMessage)}`,
      },
    );
    return expectHtml(response, opts);
  };

  const domainsPageWithResult = async (result: string): Promise<string> => {
    const flashCookie = buildFlashCookie(
      FLASH_TEST_ID,
      "Subdomain available",
      true,
      result,
    ).split(";")[0]!;
    const response = await awaitTestRequest(
      `/admin/settings/domains?flash=${FLASH_TEST_ID}`,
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
    it("shows the settings summary index and diagnostic footer links", async () => {
      const response = await adminGet("/admin/settings");
      const html = await response.text();
      expect(response.status).toBe(200);
      expectIncludesAll(html, [
        "Settings",
        "Choose a setting to view or change it.",
        'class="settings-index-links"',
        '<a href="/admin/settings/account">Account</a>',
        "Change your password and manage recovery access.",
        '<a href="/admin/settings/appearance">Appearance</a>',
        '<a href="/admin/backup">Backups</a>',
        '<a href="/admin/settings/emails">Emails</a>',
        '<a href="/admin/settings/features">Features</a>',
        '<a href="/admin/holidays">Holidays</a>',
        '<a href="/admin/listing-defaults">Listing defaults</a>',
        '<a href="/admin/settings/payment">Payment</a>',
        '<a href="/admin/privacy">Privacy</a>',
        '<a href="/admin/redirects">Redirects</a>',
        '<a href="/admin/settings/statuses">Statuses</a>',
        '<a href="/admin/settings/terms">Terms</a>',
        '<a href="/admin/settings/advanced">Advanced</a>',
        'class="settings-index-footer"',
        '<a href="/admin/debug">Debug</a>',
        '<a href="/admin/schema">System map</a>',
      ]);
      // Feature-gated and host-gated settings stay hidden until enabled.
      assert(!html.includes('href="/admin/settings/domains"'));
      assert(!html.includes('href="/admin/logistics"'));
    });

    it("does not render the country form (locale is write-once, set at /setup)", async () => {
      const html = await (await adminGet("/admin/settings")).text();
      assert(!html.includes('id="settings-country"'));
      assert(!html.includes("/admin/settings/country"));
    });

    it("returns 404 for removed legacy /admin/settings-advanced path", async () => {
      const response = await adminGet("/admin/settings-advanced");
      expect(response.status).toBe(404);
    });

    it("returns 404 for /admin/settings/domains when Bunny DNS and CDN are off", async () => {
      const response = await adminGet("/admin/settings/domains");
      expect(response.status).toBe(404);
    });
  });

  describe("flat settings pages", () => {
    it("selects the exact empty payment state", async () => {
      const html = await (await adminGet("/admin/settings/payment")).text();
      expect(html).toMatch(
        /<input checked name="paymentProvider" type="radio" value="none">/,
      );
      assertStringIncludes(html, "None (payments disabled)");
    });

    it("shows that an empty Square webhook key is not configured", async () => {
      await settings.update.paymentProvider("square");
      await settings.update.square.accessToken("square-token");

      const html = await (await adminGet("/admin/settings/payment")).text();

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
      expectIncludesAll(html, ['class="success"', "Test success message"]);
    });

    it("displays success message on the matching form when form param is provided", async () => {
      const html = await expectSettingsFormFlash(
        "/admin/settings/emails",
        "settings-business-email",
        "Business email updated",
        {
          contains: ['id="settings-business-email"', "Business email updated"],
        },
      );
      const formMatch = html.match(
        /id="settings-business-email"[\s\S]*?<\/form>/,
      );
      assertStringIncludes(formMatch![0], "Business email updated");
    });

    it("does not show success on non-matching forms on a multi-form page", async () => {
      const flashMessage = "Theme updated";
      const targetFormId = "settings-theme";
      const html = await expectSettingsFormFlash(
        "/admin/settings/appearance",
        targetFormId,
        flashMessage,
      );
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

    it("each settings page renders its expected form ids", async () => {
      const cases: readonly (readonly [string, string])[] = [
        ["/admin/settings/emails", 'id="settings-business-email"'],
        ["/admin/settings/emails", 'id="settings-email"'],
        ["/admin/settings/payment", 'id="settings-payment-provider"'],
        ["/admin/settings/embeds", 'id="settings-embed-hosts"'],
        ["/admin/settings/terms", 'id="settings-terms"'],
        ["/admin/settings/account", 'id="settings-password"'],
        ["/admin/settings/appearance", 'id="settings-theme"'],
        [
          "/admin/settings/emails/confirmation",
          'id="settings-email-tpl-confirmation"',
        ],
        ["/admin/settings/emails/admin", 'id="settings-email-tpl-admin"'],
        ["/admin/settings/advanced", 'id="settings-google-wallet"'],
        ["/admin/settings/advanced", 'id="settings-apple-wallet"'],
        ["/admin/settings/advanced", 'id="settings-address-lookup"'],
        ["/admin/settings/advanced", 'id="settings-listing-column-order"'],
        ["/admin/settings/advanced", 'id="settings-attendee-column-order"'],
        ["/admin/settings/advanced", 'id="settings-sms-gateway"'],
        ["/admin/settings/advanced", 'id="settings-calendar-feeds"'],
        ["/admin/settings/advanced", 'id="settings-show-public-api"'],
        ["/admin/settings/advanced", 'id="settings-reset-database"'],
      ];
      for (const [path, id] of cases) {
        const html = await (await adminGet(path)).text();
        assertStringIncludes(html, id, path);
      }
    });

    it("the email variable table describes every variable", async () => {
      const html = await (
        await adminGet("/admin/settings/emails/confirmation")
      ).text();
      expectIncludesAll(html, [
        "Link to view the order",
        "Picks the singular or plural word for a number",
      ]);
    });

    it("shows exact empty host settings and omits the scheduled maintenance key", async () => {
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
        const emailsHtml = await (
          await adminGet("/admin/settings/emails")
        ).text();
        assertStringIncludes(emailsHtml, ">None (disabled)</option>");
        const html = await (await adminGet("/admin/settings/advanced")).text();
        assert(!html.includes("Currently using:"));
        assert(!html.includes("Scheduled maintenance"));
      } finally {
        settings.appleWallet.resetHostConfig();
        settings.googleWallet.resetHostConfig();
      }
    });

    it("shows the exact configured wallet host labels on Advanced", async () => {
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
        const html = await (await adminGet("/admin/settings/advanced")).text();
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

      const html = await (await adminGet("/admin/settings/domains")).text();

      assertStringIncludes(html, '<span class="muted">.tickets.test</span>');
      assert(!html.includes('<input name="subdomain" type="hidden"'));
    });

    it("splits an exact subdomain preview from its full domain", async () => {
      using _env = withEnv({
        BUNNY_API_KEY: "bunny-key",
        BUNNY_DNS_SUBDOMAIN_SUFFIX: ".tickets.test",
        BUNNY_DNS_ZONE_ID: "zone-id",
        BUNNY_SCRIPT_ID: undefined,
      });

      const html = await domainsPageWithResult("my-site\nmy-site.tickets.test");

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

      const html = await domainsPageWithResult("my-site");

      expectIncludesAll(html, [
        "<strong></strong>",
        '<input name="subdomain" type="hidden" value="my-site">',
      ]);
    });

    it("shows an unvalidated custom domain and exact empty CDN target", () =>
      withCdnHostname({ error: "unavailable", ok: false }, async () => {
        await settings.update.customDomain("tickets.example.com");

        const html = await (await adminGet("/admin/settings/domains")).text();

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
          "/admin/settings/domains",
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
        const html = await (await adminGet("/admin/settings/domains")).text();

        assert(!html.includes("Your custom domain is not yet validated."));
        assert(!html.includes("Last validated:"));
      }));

    it("shows the careful-changes warning only on Advanced", async () => {
      const warning = "Be careful changing settings on this page";
      assertStringIncludes(
        await (await adminGet("/admin/settings/advanced")).text(),
        warning,
      );
      assert(
        !(await (await adminGet("/admin/settings/payment")).text()).includes(
          warning,
        ),
      );
    });

    it("renders the payment page and shows order fee only after choosing a provider", async () => {
      const withoutProvider = await (
        await adminGet("/admin/settings/payment")
      ).text();
      assert(!withoutProvider.includes('action="/admin/settings/booking-fee"'));
      await settings.update.paymentProvider("square");
      const response = await adminGet("/admin/settings/payment");
      await expectHtmlResponse(
        response,
        200,
        "Payment",
        'action="/admin/settings/booking-fee"',
      );
    });

    it("shows the settings link", async () => {
      const html = await (await adminGet("/admin/settings/payment")).text();
      expectIncludesAll(html, ['href="/admin/settings"', "Settings"]);
    });

    it("shows host email label when host email is configured", async () => {
      using _env = withEnv({
        HOST_EMAIL_API_KEY: "key-123",
        HOST_EMAIL_FROM_ADDRESS: "noreply@example.com",
        HOST_EMAIL_PROVIDER: "resend",
      });
      const html = await (await adminGet("/admin/settings/emails")).text();
      assertStringIncludes(html, "Host Resend (noreply@example.com)");
      assert(!html.includes("None (disabled)"));
    });

    it("renders the Features page with toggle links", async () => {
      const response = await adminGet("/admin/settings/features");
      await expectHtmlResponse(response, 200, "Features");
    });

    it("renders Superuser Recovery before Change Password on Account when configured", async () => {
      using _env = withEnv({ ADMIN_EMAIL_ADDRESS: "admin@example.com" });
      const html = await (await adminGet("/admin/settings/account")).text();
      expectIncludesAll(html, ["Superuser Recovery", "Change Password"]);
      expect(html.indexOf("Superuser Recovery")).toBeLessThan(
        html.indexOf("Change Password"),
      );
    });

    it("displays success message on Public API when form param is provided", async () => {
      await expectSettingsFormFlash(
        "/admin/settings/advanced",
        "settings-show-public-api",
        "API enabled",
        {
          contains: ['id="settings-show-public-api"', "API enabled"],
        },
      );
    });
  });
});
