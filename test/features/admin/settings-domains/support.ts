import { afterEach } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { bunnyCdnApi } from "#shared/bunny-cdn.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withMockBunnyCdnApi } from "#test-utils/mocks.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { adminGet, testCookie, testCsrfToken } from "#test-utils/session.ts";

export { expectActivityLogged } from "#test-utils/activity-log.ts";
export { requirePaymentProviderRecovery } from "#test-utils/settings.ts";

export const DNS_ONLY = {
  BUNNY_API_KEY: "test-bunny-key",
  BUNNY_DNS_SUBDOMAIN_SUFFIX: ".tickets",
  BUNNY_DNS_ZONE_ID: "42",
  BUNNY_SCRIPT_ID: undefined,
};

export const CDN_ONLY = {
  BUNNY_API_KEY: "test-bunny-key",
  BUNNY_DNS_ZONE_ID: undefined,
  BUNNY_SCRIPT_ID: "99",
};

export const addressPageHtml = async (): Promise<string> =>
  (await adminGet("/admin/settings/domains")).text();

const enableBunnyCdn = (): (() => void) => {
  Deno.env.set("BUNNY_API_KEY", CDN_ONLY.BUNNY_API_KEY);
  Deno.env.set("BUNNY_SCRIPT_ID", CDN_ONLY.BUNNY_SCRIPT_ID);
  const original = bunnyCdnApi.getCdnHostname;
  bunnyCdnApi.getCdnHostname = () =>
    Promise.resolve({ hostname: "mysite.b-cdn.net", ok: true as const });
  return () => {
    bunnyCdnApi.getCdnHostname = original;
  };
};

export const describeDomains = (
  name: string,
  services: "cdn" | "both",
  body: (enable: (mode?: "cdn" | "both") => void) => void,
): void =>
  describeWithEnv(
    name,
    {
      db: true,
      env: {
        BUNNY_API_KEY: undefined,
        BUNNY_DNS_SUBDOMAIN_SUFFIX: undefined,
        BUNNY_DNS_ZONE_ID: undefined,
        BUNNY_SCRIPT_ID: undefined,
      },
    },
    () => {
      let restore: (() => void) | null = null;
      const enable = (mode = services) => {
        restore = enableBunnyCdn();
        if (mode === "both") {
          Deno.env.set("BUNNY_DNS_ZONE_ID", DNS_ONLY.BUNNY_DNS_ZONE_ID);
          Deno.env.set(
            "BUNNY_DNS_SUBDOMAIN_SUFFIX",
            DNS_ONLY.BUNNY_DNS_SUBDOMAIN_SUFFIX,
          );
        }
      };
      afterEach(() => {
        restore?.();
        restore = null;
      });
      body(enable);
    },
  );

export const withValidatedDomain = (body: () => Promise<void>): Promise<void> =>
  withMockBunnyCdnApi(
    { validateCustomDomain: () => Promise.resolve({ ok: true as const }) },
    body,
  );

export const postSubdomain = async (subdomain: string): Promise<Response> =>
  handleRequest(
    mockFormRequest(
      "/admin/settings/host-subdomain",
      { csrfToken: await testCsrfToken(), subdomain },
      await testCookie(),
    ),
  );

type SubdomainCheck = {
  available: boolean;
  fullDomain: string;
  ok: true;
};

export const subdomainCheck = (available: boolean): SubdomainCheck => ({
  available,
  fullDomain: "mylisting.tickets.example.com",
  ok: true as const,
});

export const withSubdomainCheck = (
  result: Awaited<ReturnType<typeof bunnyCdnApi.checkSubdomainAvailable>>,
  body: () => Promise<void>,
): Promise<void> =>
  withMockBunnyCdnApi(
    { checkSubdomainAvailable: () => Promise.resolve(result) },
    body,
  );
