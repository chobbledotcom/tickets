import { assert } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import { SCHEMA_HASH } from "#db/migrations.ts";
import { adminDebugPage } from "#features/debug/templates.tsx";
import { LIMIT_ENTRIES } from "#shared/limits.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { assertAdminHtml } from "#test-utils/assertions/html.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  generateGoogleTestCreds,
  generateTestCerts,
} from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { withMockBunnyCdnApi } from "#test-utils/mocks.ts";
import { makeDebugState } from "./helpers.ts";

const renderDebugPage = (state: ReturnType<typeof makeDebugState>): string =>
  withOwnerRole(() => adminDebugPage(state));

const debugRow = (label: string, value: string): string =>
  `<tr><th>${label}</th><td>${value}</td></tr>`;

describeWithEnv(
  "server (admin debug env and template sections)",
  { db: true },
  () => {
    describe("GET /admin/debug with Apple Wallet env vars", () => {
      it("shows Environment variables as source when env configured", async () => {
        const certs = generateTestCerts();
        using _env = withEnv({
          APPLE_WALLET_PASS_TYPE_ID: "pass.com.env.test",
          APPLE_WALLET_SIGNING_CERT: certs.signingCert,
          APPLE_WALLET_SIGNING_KEY: certs.signingKey,
          APPLE_WALLET_TEAM_ID: "ENVTEAM01",
          APPLE_WALLET_WWDR_CERT: certs.wwdrCert,
        });
        await assertAdminHtml(
          "/admin/debug",
          debugRow("Active source", "Environment variables"),
          debugRow("Pass Type ID", "pass.com.env.test"),
        );
      });
    });

    describe("GET /admin/debug with host email env vars", () => {
      it("shows host email provider when env configured", async () => {
        using _env = withEnv({
          HOST_EMAIL_API_KEY: "re_test_key",
          HOST_EMAIL_FROM_ADDRESS: "test@example.com",
          HOST_EMAIL_PROVIDER: "resend",
        });
        await assertAdminHtml(
          "/admin/debug",
          debugRow("Host provider (env)", "resend"),
        );
      });
    });

    describe("GET /admin/debug with Google Wallet env vars", () => {
      it("shows Environment variables as source when env configured", async () => {
        const creds = await generateGoogleTestCreds();
        using _env = withEnv({
          GOOGLE_WALLET_ISSUER_ID: "9876543210",
          GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL:
            "env@test.iam.gserviceaccount.com",
          GOOGLE_WALLET_SERVICE_ACCOUNT_KEY: creds.serviceAccountKey,
        });
        await assertAdminHtml(
          "/admin/debug",
          debugRow("Active source", "Environment variables"),
          debugRow("Issuer ID", "9876543210"),
        );
      });
    });

    describe("GET /admin/debug with Bunny CDN enabled", () => {
      it("shows CDN as configured when Bunny CDN is enabled", async () => {
        using _env = withEnv({
          BUNNY_API_KEY: "test-key",
          BUNNY_SCRIPT_ID: "99",
        });
        await withMockBunnyCdnApi(
          {
            getCdnHostname: () =>
              Promise.resolve({
                hostname: "mysite.b-cdn.net",
                ok: true as const,
              }),
          },
          async () => {
            await assertAdminHtml(
              "/admin/debug",
              "badge-ok",
              "CDN management",
              "mysite.b-cdn.net",
            );
          },
        );
      });

      it("shows empty CDN hostname when edge script API fails", async () => {
        using _env = withEnv({
          BUNNY_API_KEY: "test-key",
          BUNNY_SCRIPT_ID: "99",
        });
        await withMockBunnyCdnApi(
          {
            getCdnHostname: () =>
              Promise.resolve({ error: "API error", ok: false as const }),
          },
          async () => {
            const html = await assertAdminHtml("/admin/debug", "badge-ok");
            assert(!html.includes("mysite.b-cdn.net"));
          },
        );
      });
    });

    describe("GET /admin/debug with Bunny storage backend", () => {
      it("shows Bunny CDN badge when storage zone is configured", async () => {
        using _env = withEnv({
          STORAGE_ZONE_KEY: "zone-key",
          STORAGE_ZONE_NAME: "my-zone",
        });
        await assertAdminHtml("/admin/debug", "Bunny CDN");
      });

      it("shows Local filesystem badge when local storage is configured", async () => {
        using _env = withEnv({ LOCAL_STORAGE_PATH: "/tmp/test-storage" });
        await assertAdminHtml("/admin/debug", "Local filesystem");
      });
    });

    describe("GET /admin/debug with Bunny DNS enabled", () => {
      it("shows DNS subdomain as configured with suffix", async () => {
        using _env = withEnv({
          BUNNY_API_KEY: "test-key",
          BUNNY_DNS_SUBDOMAIN_SUFFIX: ".tickets",
          BUNNY_DNS_ZONE_ID: "12345",
        });
        await assertAdminHtml("/admin/debug", "DNS subdomain", ".tickets");
      });

      it("shows registered subdomain when set", () => {
        const state = makeDebugState({
          bunny: {
            cdnEnabled: false,
            cdnHostname: "",
            customDomain: "",
            dnsEnabled: true,
            registeredSubdomain: "mylisting.example.com",
            storageBackend: "none",
            subdomainSuffix: ".tickets",
          },
        });
        const html = renderDebugPage(state);
        expectIncludesAll(html, ["mylisting.example.com", ".tickets"]);
      });
    });

    describe("Site section with spam protection configured", () => {
      it("shows spam protection as configured when Botpoison keys are set", async () => {
        using _env = withEnv({
          BOTPOISON_PUBLIC_KEY: "test-public",
          BOTPOISON_SECRET_KEY: "test-secret",
        });
        await assertAdminHtml("/admin/debug", "Spam protection", "Configured");
      });
    });

    describe("Availability section", () => {
      it("shows Active write access by default", async () => {
        await assertAdminHtml(
          "/admin/debug",
          "Availability",
          "Write access",
          "Active",
          "Read-only from",
          "Renewal URL",
          "Server time (UTC)",
        );
      });

      it("shows Read-only state, the cutoff, and the renewal badge", async () => {
        using _env = withEnv({
          READ_ONLY_FROM: "2000-01-01T00:00:00Z",
          RENEWAL_URL: "https://example.com/renew",
        });
        await assertAdminHtml(
          "/admin/debug",
          "Read-only",
          "2000-01-01T00:00:00Z",
          "Configured",
        );
      });

      it("shows Expiring soon when within the warning window", async () => {
        const soon = new Date(Date.now() + 3 * 86_400_000).toISOString();
        using _env = withEnv({ READ_ONLY_FROM: soon });
        await assertAdminHtml("/admin/debug", "Expiring soon");
      });
    });

    describe("Database schema section", () => {
      it("shows the schema hash and an up-to-date status", async () => {
        await assertAdminHtml(
          "/admin/debug",
          "Schema status",
          "Up to date",
          "Schema hash",
          SCHEMA_HASH,
        );
      });

      it("names the company running the database", () => {
        const hosts = {
          bunny: "Bunny",
          local: "Local file",
          other: "Other",
          turso: "Turso",
        } as const;
        for (const [host, label] of Object.entries(hosts)) {
          const state = makeDebugState({
            database: {
              host: host as keyof typeof hosts,
              hostConfigured: true,
              schemaHash: "deadbeef",
              schemaInSync: true,
            },
          });
          const html = renderDebugPage(state);
          expectIncludesAll(html, ["Database host", `<td>${label}</td>`]);
        }
      });

      it("shows Out of sync and the hash when markers do not match", () => {
        const state = makeDebugState({
          database: {
            host: "bunny",
            hostConfigured: true,
            schemaHash: "deadbeef",
            schemaInSync: false,
          },
        });
        const html = renderDebugPage(state);
        expectIncludesAll(html, ["Out of sync", "deadbeef"]);
      });
    });

    describe("Limits section", () => {
      it("shows limits table with all entries", async () => {
        const html = await assertAdminHtml("/admin/debug", "Limits");
        for (const entry of LIMIT_ENTRIES) {
          expectIncludesAll(html, [entry.envKey, entry.label]);
        }
      });

      it("shows overridden indicator when current differs from default", () => {
        const state = makeDebugState({
          limits: [
            {
              current: 200,
              defaultValue: 100,
              envKey: "TEST_LIMIT",
              label: "Test limit",
              unit: "bytes",
            },
          ],
        });
        const html = renderDebugPage(state);
        expectIncludesAll(html, ["200B", "(overridden)"]);
      });
    });
  },
);
