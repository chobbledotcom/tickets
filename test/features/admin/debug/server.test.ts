import { assert, assertStringIncludes } from "@std/assert";
import { describe, it as test } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { getRuntimeInfo } from "#shared/runtime.ts";
import { assertAdminHtml, expectHtmlResponse } from "#test-utils/assertions.ts";
import {
  generateGoogleTestCreds,
  generateTestCerts,
  getMismatchedAppleWalletKey,
} from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { nonRsaCertificatePem } from "#test-utils/der.ts";
import { withEnv } from "#test-utils/env.ts";
import { adminGet, getTestSession } from "#test-utils/session.ts";
import { activateStripe, enablePublicSite } from "#test-utils/settings.ts";

const debugRow = (label: string, value: string): string =>
  `<tr><th>${label}</th><td>${value}</td></tr>`;

const debugStatusRow = (label: string, configured: boolean): string =>
  debugRow(
    label,
    configured
      ? '<span class="badge-ok">Configured</span>'
      : '<span class="badge-missing">Not configured</span>',
  );

/** Each debug page section and the text it must show, in page order. */
const SECTION_CONTENT: Readonly<Record<string, string[]>> = {
  "shows Apple Wallet section": [
    "Apple Wallet",
    "DB config",
    "Env var config",
    "Active source",
    "Pass Type ID",
  ],
  "shows Build section": ["Build", "Timestamp", "Commit"],
  "shows breadcrumb back to settings": ['href="/admin/settings"', "Settings"],
  "shows combined Bunny section with storage, CDN, and DNS": [
    "Bunny",
    "File storage (images)",
    "CDN management",
    "CDN hostname",
    "Custom domain",
    "DNS subdomain",
    "Subdomain suffix",
    "Registered subdomain",
  ],
  "shows combined Database &amp; Domain section": [
    "Database &amp; Domain",
    "DB_URL",
    "Effective domain",
  ],
  "shows Email section": [
    "Email",
    "Provider (DB)",
    "From address",
    "Host provider (env)",
  ],
  "shows Notifications section": ["Notifications", "NTFY URL"],
  "shows Payments section": ["Payments", "Provider", "API key", "Webhook"],
  "shows Runtime section with version rows": [
    "Runtime",
    "Host runtime",
    "Deno version",
    "V8 version",
    "TypeScript version",
    "Node compatibility",
    "OS / architecture",
    "User agent",
  ],
};

/** Store a complete Apple Wallet config with the requested signing key. */
const configureAppleDebug = async (
  signingKey = generateTestCerts().signingKey,
): Promise<void> => {
  const certs = generateTestCerts();
  await Promise.all([
    settings.update.appleWallet.passTypeId("pass.com.test.tickets"),
    settings.update.appleWallet.teamId("TESTTEAM01"),
    settings.update.appleWallet.signingCert(certs.signingCert),
    settings.update.appleWallet.signingKey(signingKey),
    settings.update.appleWallet.wwdrCert(certs.wwdrCert),
  ]);
};

describeWithEnv("server (admin debug)", { db: true }, () => {
  describe("GET /admin/debug", () => {
    test("renders debug page when authenticated", async () => {
      const response = await adminGet("/admin/debug");
      await expectHtmlResponse(response, 200, "Debug Info");
    });

    for (const [name, expected] of Object.entries(SECTION_CONTENT)) {
      test(name, async () => {
        await assertAdminHtml("/admin/debug", ...expected);
      });
    }

    test("shows the actual Deno version it is running on", async () => {
      const { denoVersion } = getRuntimeInfo();
      const html = await assertAdminHtml("/admin/debug", "Deno version");
      assertStringIncludes(html, denoVersion);
    });

    test("shows Apple Wallet cert validation as Not set when unconfigured", async () => {
      await assertAdminHtml(
        "/admin/debug",
        debugRow("Pass Type ID", "—"),
        debugRow("Active source", "None"),
        debugRow("Signing certificate", "Not set"),
        debugRow("Signing key", "Not set"),
        debugRow("WWDR certificate", "Not set"),
      );
    });

    test("does not expose secret keys or full URLs", async () => {
      const html = await assertAdminHtml("/admin/debug");
      assert(!html.includes("sk_test_"));
      assert(!html.includes("sk_live_"));
      assert(!html.includes("ntfy.sh"));
    });

    test("shows exact empty and unconfigured values", async () => {
      using _env = withEnv({
        DB_URL: undefined,
        NTFY_URL: undefined,
        SENTRY_URL: undefined,
      });
      await settings.update.customDomain("hidden.example.test");
      await assertAdminHtml(
        "/admin/debug",
        debugRow("Provider", "None"),
        debugRow("Mode", "—"),
        debugStatusRow("API key", false),
        debugStatusRow("Webhook", false),
        debugRow("From address", "—"),
        debugRow("Host provider (env)", "None"),
        debugStatusRow("NTFY URL", false),
        debugStatusRow("Sentry URL", false),
        debugRow("CDN hostname", "—"),
        debugRow("Custom domain", "—"),
        debugStatusRow("DB_URL", false),
        debugRow("Database host", "—"),
        debugRow("Read-only from", "—"),
        debugStatusRow("Renewal URL", false),
      );
    });

    test("shows no secrets disclaimer", async () => {
      await assertAdminHtml("/admin/debug", "No secrets or keys are shown");
    });
  });

  describe("GET /admin/debug with Stripe configured", () => {
    test("shows stripe as provider with key and webhook status", async () => {
      await settings.update.paymentProvider("stripe");
      await activateStripe("whsec_fake", "we_fake", "sk_test_fake");
      await assertAdminHtml("/admin/debug", "stripe", "Configured");
    });

    test("shows Test mode for a test-prefixed key without leaking it", async () => {
      await settings.update.paymentProvider("stripe");
      await settings.update.stripe.secretKey("sk_test_fake");
      const html = await assertAdminHtml("/admin/debug", "Mode", "Test");
      assert(!html.includes("sk_test_fake"));
    });

    test("shows Live mode for a live-prefixed key", async () => {
      await settings.update.paymentProvider("stripe");
      await settings.update.stripe.secretKey("sk_live_fake");
      const html = await assertAdminHtml("/admin/debug", "Live");
      assert(!html.includes("sk_live_fake"));
    });

    test("shows an em dash for mode when no key is set", async () => {
      await settings.update.paymentProvider("stripe");
      await assertAdminHtml(
        "/admin/debug",
        debugRow("Provider", "stripe"),
        debugRow("Mode", "—"),
        debugStatusRow("Webhook", false),
      );
    });
  });

  describe("GET /admin/debug with Square configured", () => {
    test("shows square as provider with webhook status", async () => {
      await settings.update.paymentProvider("square");
      await settings.update.square.webhookSignatureKey("sig_fake");
      await assertAdminHtml("/admin/debug", "square");
    });

    test("shows Live mode when sandbox is disabled", async () => {
      await settings.update.paymentProvider("square");
      await assertAdminHtml(
        "/admin/debug",
        debugRow("Provider", "square"),
        debugRow("Mode", "Live"),
        debugStatusRow("Webhook", false),
      );
    });

    test("shows Sandbox mode when sandbox is enabled", async () => {
      await settings.update.paymentProvider("square");
      await settings.update.square.sandbox(true);
      await assertAdminHtml("/admin/debug", "square", "Mode", "Sandbox");
    });
  });

  describe("GET /admin/debug with SumUp configured", () => {
    test("shows sumup as provider with key and webhook status", async () => {
      await settings.update.paymentProvider("sumup");
      await settings.update.sumup.apiKey("sk_test_fake");
      await settings.update.sumup.merchantCode("MC_fake");
      await assertAdminHtml("/admin/debug", "sumup", "Configured");
    });

    test("shows an em dash for a SumUp key, which names no mode", async () => {
      await settings.update.paymentProvider("sumup");
      await settings.update.sumup.apiKey("sup_sk_fake");
      await assertAdminHtml("/admin/debug", "sumup", "Mode", "—");
    });
  });

  describe("GET /admin/debug with Apple Wallet DB config", () => {
    test("shows Database as source with valid cert status", async () => {
      await configureAppleDebug();
      await assertAdminHtml(
        "/admin/debug",
        debugRow("Active source", "Database"),
        debugRow("Pass Type ID", "pass.com.test.tickets"),
        debugRow("Signing certificate", "Valid"),
        debugRow("Signing key", "Valid"),
        debugRow("WWDR certificate", "Valid"),
      );
    });

    test("shows Invalid PEM for bad certificate data", async () => {
      await Promise.all([
        settings.update.appleWallet.passTypeId("pass.com.test.tickets"),
        settings.update.appleWallet.teamId("TESTTEAM01"),
        settings.update.appleWallet.signingCert("not-a-valid-pem"),
        settings.update.appleWallet.signingKey("not-a-valid-pem"),
        settings.update.appleWallet.wwdrCert("not-a-valid-pem"),
      ]);
      await assertAdminHtml(
        "/admin/debug",
        debugRow("Signing certificate", "Invalid PEM"),
        debugRow("Signing key", "Invalid PEM"),
        debugRow("WWDR certificate", "Invalid PEM"),
      );
    });

    test("shows a non-RSA WWDR intermediate as valid", async () => {
      await configureAppleDebug();
      await settings.update.appleWallet.wwdrCert(nonRsaCertificatePem());
      await assertAdminHtml(
        "/admin/debug",
        debugRow("WWDR certificate", "Valid"),
      );
    });

    test("shows a valid certificate beside an invalid key", async () => {
      await configureAppleDebug("not-a-valid-pem");
      await assertAdminHtml(
        "/admin/debug",
        debugRow("Signing certificate", "Valid"),
        debugRow("Signing key", "Invalid PEM"),
      );
    });

    test("shows an invalid certificate beside a valid key", async () => {
      await configureAppleDebug();
      await settings.update.appleWallet.signingCert("not-a-valid-pem");
      await assertAdminHtml(
        "/admin/debug",
        debugRow("Signing certificate", "Invalid PEM"),
        debugRow("Signing key", "Valid"),
      );
    });

    test("shows when the signing certificate and key do not match", async () => {
      await configureAppleDebug(getMismatchedAppleWalletKey());
      await assertAdminHtml(
        "/admin/debug",
        debugRow("Signing certificate", "Does not match key"),
        debugRow("Signing key", "Does not match certificate"),
      );
    });
  });

  describe("GET /admin/debug with Google Wallet section", () => {
    test("shows Google Wallet section when unconfigured", async () => {
      await assertAdminHtml(
        "/admin/debug",
        "Google Wallet",
        debugRow("Issuer ID", "—"),
        debugRow("Active source", "None"),
        debugRow("Private key", "Not set"),
      );
    });
  });

  describe("GET /admin/debug with Google Wallet DB config", () => {
    test("shows Database as source with valid key status", async () => {
      const creds = await generateGoogleTestCreds();
      await Promise.all([
        settings.update.googleWallet.issuerId(creds.issuerId),
        settings.update.googleWallet.serviceAccountEmail(
          creds.serviceAccountEmail,
        ),
        settings.update.googleWallet.serviceAccountKey(creds.serviceAccountKey),
      ]);
      await assertAdminHtml(
        "/admin/debug",
        debugRow("Active source", "Database"),
        debugRow("Issuer ID", creds.issuerId),
        debugRow("Private key", "Valid"),
      );
    });

    test("shows Invalid key for bad private key data", async () => {
      await Promise.all([
        settings.update.googleWallet.issuerId("1234567890"),
        settings.update.googleWallet.serviceAccountEmail(
          "test@test.iam.gserviceaccount.com",
        ),
        settings.update.googleWallet.serviceAccountKey("not-a-valid-key"),
      ]);
      await assertAdminHtml(
        "/admin/debug",
        debugRow("Private key", "Invalid key"),
      );
    });
  });

  describe("Site section", () => {
    test("shows site configuration rows with values from setup", async () => {
      await assertAdminHtml(
        "/admin/debug",
        "Site",
        "Public site",
        "Public API",
        "Contact form",
        "Spam protection",
        "Country",
        "Currency",
        "Timezone",
        "Order fee",
        "GBP",
        "UTC",
        "0%",
      );
    });

    test("shows Hidden/Disabled badges when features are off", async () => {
      await assertAdminHtml("/admin/debug", "Hidden", "Disabled");
    });

    test("shows Visible/Enabled badges and the booking fee when features are on", async () => {
      await getTestSession();
      await Promise.all([
        enablePublicSite(),
        settings.update.showPublicApi(true),
        settings.update.contactFormEnabled(true),
        settings.update.bookingFee("2.5"),
      ]);
      await assertAdminHtml("/admin/debug", "Visible", "Enabled", "2.5%");
    });
  });
});
