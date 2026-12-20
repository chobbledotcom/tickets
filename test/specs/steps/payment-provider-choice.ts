import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { settings } from "#db/settings.ts";
import { bunnyCdnApi } from "#shared/bunny-cdn.ts";
import {
  openAdminPage,
  scenarioBrowser,
  submitRenderedAdminForm,
} from "#test/specs/support/browser.ts";
import { expectPostRedirect } from "#test/specs/support/flash.ts";
import { fillInAndSend } from "#test/specs/support/form-controls.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { hasCheckedInput, inputTagWithValue } from "#test-utils/csrf.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { withEnv } from "#test-utils/env.ts";
import { withMockBunnyCdnApi } from "#test-utils/mocks.ts";
import { requirePaymentProviderRecovery } from "#test-utils/settings.ts";

Given(
  "a Stripe test key is saved while Square takes payments",
  async function (this: TicketsWorld): Promise<void> {
    await settings.update.stripe.secretKey("sk_test_evidence");
    await settings.update.paymentProvider("square");
  },
);

When(
  "the organiser changes the payment provider to Stripe",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await submitRenderedAdminForm(
      this,
      "/admin/settings/payment",
      "Save Payment Provider",
      { paymentProvider: "stripe" },
    );
    expectPostRedirect(browser, "/admin/settings/payment");
    expect(browser.currentUrl).toBe("/admin/settings/payment");
  },
);

Then(
  "the payment settings show Stripe selected with its saved key in test mode",
  function (this: TicketsWorld): void {
    const browser = scenarioBrowser(this);
    expect(
      hasCheckedInput(browser.currentHtml, "paymentProvider", "stripe"),
    ).toBe(true);
    expect(
      hasCheckedInput(browser.currentHtml, "paymentProvider", "square"),
    ).toBe(false);
    for (const provider of ["Square", "Stripe", "SumUp"]) {
      assertStringIncludes(browser.pageText, provider);
    }
    expectIncludesAll(browser.pageText, [
      "Your Stripe credentials are saved",
      "Test mode:",
      "No real charges will be made",
    ]);
  },
);

const submitButton = (html: string, label: string): string => {
  const button = [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)]
    .map(([markup]) => markup)
    .find((markup) => markup.includes(`<span>${label}</span>`));
  if (!button) throw new Error(`The page has no "${label}" button`);
  return button;
};

const expectButtonDisabled = (
  html: string,
  label: string,
  disabled: boolean,
): void => {
  expect(submitButton(html, label).includes(" disabled")).toBe(disabled);
};

const setUpProviderRecovery = (): Promise<void> =>
  requirePaymentProviderRecovery();

Given(
  "Stripe and Square were configured before new sales were turned off",
  async function (this: TicketsWorld): Promise<void> {
    await setUpProviderRecovery();
  },
);

Given(
  "provider recovery is needed and both domain options are available",
  async function (this: TicketsWorld): Promise<void> {
    await setUpProviderRecovery();
    const env = withEnv({
      BUNNY_API_KEY: "bunny-key",
      BUNNY_DNS_SUBDOMAIN_SUFFIX: ".tickets",
      BUNNY_DNS_ZONE_ID: "42",
      BUNNY_SCRIPT_ID: "script-id",
    });
    const original = bunnyCdnApi.getCdnHostname;
    bunnyCdnApi.getCdnHostname = () =>
      Promise.resolve({ hostname: "site.b-cdn.net", ok: true as const });
    this.cleanup.add(
      () => {
        bunnyCdnApi.getCdnHostname = original;
      },
      () => env.dispose(),
    );
  },
);

When(
  "the organiser opens the payment settings",
  async function (this: TicketsWorld): Promise<void> {
    await openAdminPage(this, "/admin/settings/payment");
  },
);

When(
  "the organiser opens the domain settings",
  async function (this: TicketsWorld): Promise<void> {
    await openAdminPage(this, "/admin/settings/domains");
  },
);

When(
  "the organiser chooses Stripe for existing payments",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await submitRenderedAdminForm(
      this,
      "/admin/settings/payment",
      "Save existing payment provider",
      { existingPaymentProvider: "stripe" },
    );
    expectPostRedirect(browser, "/admin/settings/payment");
    expect(browser.currentUrl).toBe("/admin/settings/payment");
  },
);

When(
  "the organiser checks whether the host subdomain {string} is available",
  async function (this: TicketsWorld, subdomain: string): Promise<void> {
    await withMockBunnyCdnApi(
      {
        checkSubdomainAvailable: () =>
          Promise.resolve({
            available: true,
            fullDomain: `${subdomain}.tickets`,
            ok: true as const,
          }),
      },
      async () => {
        await submitRenderedAdminForm(
          this,
          "/admin/settings/domains",
          "Check if the name is free",
          { subdomain },
        );
      },
    );
  },
);

When(
  "the organiser registers the host subdomain {string}",
  async function (this: TicketsWorld, subdomain: string): Promise<void> {
    await withMockBunnyCdnApi(
      {
        registerBunnySubdomain: () =>
          Promise.resolve({
            fullDomain: `${subdomain}.tickets`,
            ok: true as const,
          }),
      },
      async () => {
        const browser = scenarioBrowser(this);
        await fillInAndSend(
          browser,
          { save: "1", subdomain },
          "Register subdomain",
        );
        expectPostRedirect(browser, "/admin");
        expect(browser.currentUrl).toBe("/admin");
      },
    );
  },
);

Then(
  "the organiser must choose the provider for existing payments",
  function (this: TicketsWorld): void {
    const browser = scenarioBrowser(this);
    expectIncludesAll(browser.pageText, [
      "Provider for existing payments",
      "New sales will stay off.",
    ]);
    assertStringIncludes(
      browser.currentHtml,
      'id="settings-payment-provider-recovery"',
    );
    for (const provider of ["stripe", "square"]) {
      const input = inputTagWithValue(
        browser.currentHtml,
        provider,
        "existingPaymentProvider",
      );
      expectIncludesAll(input, [
        'name="existingPaymentProvider"',
        "required",
        `value="${provider}"`,
      ]);
    }
  },
);

Then(
  "new sales stay off and the saved Stripe settings remain available",
  function (this: TicketsWorld): void {
    const browser = scenarioBrowser(this);
    expect(
      hasCheckedInput(browser.currentHtml, "paymentProvider", "none"),
    ).toBe(true);
    assert(
      !browser.currentHtml.includes('id="settings-payment-provider-recovery"'),
    );
    assertStringIncludes(browser.currentHtml, 'id="settings-stripe"');
  },
);

Then(
  "custom domain changes are unavailable until a provider is chosen",
  function (this: TicketsWorld): void {
    const browser = scenarioBrowser(this);
    expectButtonDisabled(browser.currentHtml, "Save custom domain", true);
    assertStringIncludes(
      browser.pageText,
      "Choose the provider for existing payments before changing your domain.",
    );
  },
);

Then(
  "custom domain changes are available again",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await openAdminPage(this, "/admin/settings/domains");
    expectButtonDisabled(browser.currentHtml, "Save custom domain", false);
    assert(
      !browser.pageText.includes(
        "Choose the provider for existing payments before changing your domain.",
      ),
    );
  },
);

Then(
  "host subdomain registration is unavailable until a provider is chosen",
  function (this: TicketsWorld): void {
    const browser = scenarioBrowser(this);
    expectButtonDisabled(browser.currentHtml, "Register subdomain", true);
    assertStringIncludes(
      browser.pageText,
      "Choose the provider for existing payments before changing your domain.",
    );
  },
);

Then(
  "host subdomain registration is available again",
  function (this: TicketsWorld): void {
    const browser = scenarioBrowser(this);
    expectButtonDisabled(browser.currentHtml, "Register subdomain", false);
    assert(
      !browser.pageText.includes(
        "Choose the provider for existing payments before changing your domain.",
      ),
    );
  },
);

Then(
  "the host subdomain {string} is registered",
  function (this: TicketsWorld, domain: string): void {
    expect(settings.bunnySubdomain).toBe(domain);
  },
);
