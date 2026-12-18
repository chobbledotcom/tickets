import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import {
  DNS_ONLY,
  describeDomains,
  expectActivityLogged,
  requirePaymentProviderRecovery,
  withValidatedDomain,
} from "#test/features/admin/settings-domains/support.ts";
import {
  expectFlash,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { withEnv } from "#test-utils/env.ts";
import { withMockBunnyCdnApi } from "#test-utils/mocks.ts";
import { adminFormPost } from "#test-utils/session.ts";

const REDIRECT =
  "/admin/settings/domains?form=settings-custom-domain#settings-custom-domain";

describeDomains("POST /admin/settings/custom-domain", "cdn", (enable) => {
  const post = (customDomain?: string) =>
    adminFormPost(
      "/admin/settings/custom-domain",
      customDomain === undefined ? undefined : { customDomain },
    );

  it("reports the missing CDN when the host offers only DNS", async () => {
    using _env = withEnv(DNS_ONLY);
    const { response } = await post("tickets.example.com");
    expectRedirectWithFlash(
      REDIRECT,
      "Bunny CDN is not configured",
      false,
    )(response);
  });

  it("blocks changes until payment provider recovery is complete", async () => {
    enable();
    await requirePaymentProviderRecovery();
    const { response } = await post("tickets.example.com");
    expectRedirectWithFlash(
      REDIRECT,
      "Choose the provider for existing payments before changing your domain.",
      false,
    )(response);
    expect(settings.customDomain).toBe("");
  });

  it("saves and validates a normalized domain", async () => {
    enable();
    await withValidatedDomain(async () => {
      const { response } = await post("Tickets.Example.COM");
      expectRedirectWithFlash(
        REDIRECT,
        "Custom domain saved and validated",
      )(response);
      expect(settings.customDomain).toBe("tickets.example.com");
      expect(settings.customDomainLastValidated).not.toBe("");
      await expectActivityLogged("Custom domain set to tickets.example.com");
      await expectActivityLogged("Custom domain validated");
    });
  });

  it("saves the domain and reports a validation failure", async () => {
    enable();
    await withMockBunnyCdnApi(
      {
        validateCustomDomain: () =>
          Promise.resolve({
            error: "DNS not configured",
            ok: false as const,
          }),
      },
      async () => {
        const { response } = await post("tickets.example.com");
        expectRedirectWithFlash(
          REDIRECT,
          expect.stringContaining("Validation failed: DNS not configured"),
          false,
        )(response);
        expectFlash(
          response,
          expect.stringContaining("DNS not configured"),
          false,
        );
        expect(settings.customDomain).toBe("tickets.example.com");
        expect(settings.customDomainLastValidated).toBe("");
      },
    );
  });

  for (const field of ["empty", "missing"] as const) {
    it(`clears the domain when the field is ${field}`, async () => {
      enable();
      await settings.update.customDomain("tickets.example.com");
      const { response } = await post(field === "empty" ? "" : undefined);
      expectRedirectWithFlash(REDIRECT, "Custom domain cleared")(response);
      expect(settings.customDomain).toBe("");
      await expectActivityLogged("Custom domain cleared");
    });
  }

  it("does not clear the domain while another settings task runs", async () => {
    enable();
    await settings.update.customDomain("tickets.example.com");
    await settings.update.currentTask("payment-provider-stripe");
    try {
      const { response } = await post("");
      expectRedirectWithFlash(
        REDIRECT,
        "Another task is already in progress",
        false,
      )(response);
      expect(settings.customDomain).toBe("tickets.example.com");
    } finally {
      await settings.update.currentTask("");
    }
  });

  it("rejects an invalid domain", async () => {
    enable();
    const { response } = await post("not a domain!");
    expectRedirectWithFlash(REDIRECT, "Invalid domain format", false)(response);
  });

  it("holds the custom-domain task lock while validating", async () => {
    enable();
    await withMockBunnyCdnApi(
      {
        validateCustomDomain: () => {
          expect(settings.currentTask).toBe("custom-domain");
          return Promise.resolve({ ok: true as const });
        },
      },
      async () => {
        await post("tickets.example.com");
      },
    );
  });
});
