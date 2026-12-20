import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  CDN_ONLY,
  DNS_ONLY,
  describeDomains,
} from "#test/features/admin/settings-domains/support.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { extractInputValue } from "#test-utils/csrf.ts";
import { withEnv } from "#test-utils/env.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

const CUSTOM = "/admin/settings/custom-domain";
const HOST = "/admin/settings/host-subdomain";

const LONG_FIELDS = [
  {
    data: { customDomain: `${"a".repeat(MAX_INPUT_LENGTH - 11)}.example.com` },
    env: DNS_ONLY,
    message: "Domain must be 250 characters or fewer",
    path: CUSTOM,
  },
  {
    data: { subdomain: "s".repeat(MAX_INPUT_LENGTH + 1) },
    env: CDN_ONLY,
    message: "Subdomain must be 250 characters or fewer",
    path: HOST,
  },
] as const;

const settingsVersion = async (): Promise<string> => {
  const html = await (await adminGet("/admin/settings/advanced")).text();
  const version = extractInputValue(html, "settingsVersion");
  if (version === null) throw new Error("The settings version is missing.");
  return version;
};

describeDomains("Domains form access", "cdn", () => {
  it("checks CSRF before it refuses a disabled page", async () => {
    const { response } = await adminFormPost(CUSTOM, { csrfToken: "invalid" });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("Invalid CSRF token");
  });

  it("refuses every command before validation, settings writes or Bunny calls when both services are off", async () => {
    const version = await settingsVersion();
    using fetch = stubFetch(new Error("Unexpected external call"));
    for (const { path, data } of [
      { data: { customDomain: "tickets.example.com" }, path: CUSTOM },
      { data: {}, path: `${CUSTOM}/validate` },
      { data: { subdomain: "mylisting" }, path: HOST },
      { data: { save: "1", subdomain: "mylisting" }, path: HOST },
      ...LONG_FIELDS,
    ]) {
      const { response } = await adminFormPost(path, data);
      expect(response.status).toBe(404);
    }
    expect(await settingsVersion()).toBe(version);
    expect(fetch.calls).toHaveLength(0);
  });

  for (const { data, env, message, path } of LONG_FIELDS) {
    it(`checks the field limit before the service error at ${path}`, async () => {
      using _env = withEnv(env);
      const version = await settingsVersion();
      using fetch = stubFetch(new Error("Unexpected external call"));
      const { response } = await adminFormPost(path, data);
      expect(response.status).toBe(302);
      expectFlash(response, message, false);
      expect(await settingsVersion()).toBe(version);
      expect(fetch.calls).toHaveLength(0);
    });
  }
});
