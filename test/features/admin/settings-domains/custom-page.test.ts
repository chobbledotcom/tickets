import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import {
  addressPageHtml,
  describeCustomDomain,
} from "#test/features/admin/settings-domains/support.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";
import { mockRequestWithHost } from "#test-utils/request.ts";
import { testCookie } from "#test-utils/session.ts";

describeCustomDomain("custom domain settings page", (enable) => {
  it("returns 404 when neither Bunny CDN nor Bunny DNS is configured", async () => {
    const response = await handleRequest(
      mockRequestWithHost("/admin/settings/domains", "localhost", {
        headers: { cookie: await testCookie() },
      }),
    );
    expect(response.status).toBe(404);
  });

  it("hides the custom domain form when only Bunny DNS is configured", async () => {
    using _env = withEnv({
      BUNNY_API_KEY: "bunny-key",
      BUNNY_DNS_SUBDOMAIN_SUFFIX: ".tickets.test",
      BUNNY_DNS_ZONE_ID: "zone-id",
    });
    assert(!(await addressPageHtml()).includes('id="settings-custom-domain"'));
  });

  it("shows the custom domain form when Bunny CDN is configured", async () => {
    enable();
    const html = await addressPageHtml();
    expectIncludesAll(html, ['id="settings-custom-domain"', "Custom domain"]);
  });

  it("leads with the host subdomain section, above the custom domain section", async () => {
    enable();
    using _env = withEnv({
      BUNNY_DNS_SUBDOMAIN_SUFFIX: ".tickets.test",
      BUNNY_DNS_ZONE_ID: "zone-id",
    });
    const html = await addressPageHtml();
    assertStringIncludes(html, 'id="settings-host-subdomain"');
    expect(html.indexOf('id="settings-host-subdomain"')).toBeLessThan(
      html.indexOf('id="settings-custom-domain"'),
    );
  });

  it("hides validation when no custom domain is saved", async () => {
    enable();
    assert(
      !(await addressPageHtml()).includes(
        'id="settings-custom-domain-validate"',
      ),
    );
  });

  it("shows validation instructions for a saved domain", async () => {
    enable();
    await settings.update.customDomain("tickets.example.com");
    const html = await addressPageHtml();
    expectIncludesAll(html, [
      'id="settings-custom-domain-validate"',
      "Make one CNAME record like this:",
      "Open the DNS settings for your domain. These are often with the company you bought it from.",
      "CNAME",
      "tickets.example.com",
      "mysite.b-cdn.net",
      "not yet validated",
      "will not work until validation is complete",
    ]);
  });

  it("shows the last validation time without the warning", async () => {
    enable();
    const cookie = await testCookie();
    const token = cookie.split("=").slice(1).join("=");
    await settings.update.customDomain("tickets.example.com");
    await settings.update.customDomainLastValidated();
    const response = await handleRequest(
      mockRequestWithHost("/admin/settings/domains", "tickets.example.com", {
        headers: { cookie: `__Host-session=${token}` },
      }),
    );
    const html = await response.text();
    assertStringIncludes(html, "Last validated:");
    assert(!html.includes("not yet validated"));
  });
});
