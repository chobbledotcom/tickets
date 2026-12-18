import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MAX_EMAIL_TEMPLATE_LENGTH } from "#db/settings/constants.ts";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { settings } from "#db/settings.ts";
import { mapSequential } from "#fp";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  expectFlash,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

describeWithEnv("settings length refusals", { db: true }, () => {
  const cases = [
    ["email", "emailApiKey", MAX_INPUT_LENGTH],
    ["email", "emailFromAddress", MAX_INPUT_LENGTH],
    ["sms-gateway", "smsGatewayUsername", MAX_INPUT_LENGTH],
    ["sms-gateway", "smsGatewayBaseUrl", MAX_INPUT_LENGTH],
    ["sms-gateway", "smsGatewayPassword", MAX_INPUT_LENGTH],
    ["sms-gateway", "smsGatewayPassphrase", MAX_INPUT_LENGTH],
    ["sms-gateway", "smsGatewayWebhookSecret", MAX_INPUT_LENGTH],
    ["apple-wallet", "appleWalletTeamId", MAX_INPUT_LENGTH],
    ["apple-wallet", "appleWalletSigningKey", MAX_TEXTAREA_LENGTH],
    ["google-wallet", "googleWalletServiceAccountEmail", MAX_INPUT_LENGTH],
    ["google-wallet", "googleWalletServiceAccountKey", MAX_TEXTAREA_LENGTH],
    ["email-templates/confirmation", "subject", MAX_INPUT_LENGTH],
    ["email-templates/confirmation", "html", MAX_EMAIL_TEMPLATE_LENGTH],
    ["email-templates/confirmation", "text", MAX_EMAIL_TEMPLATE_LENGTH],
    ["embed-hosts", "embedHosts", MAX_INPUT_LENGTH],
    ["business-email", "businessEmail", MAX_INPUT_LENGTH],
    ["terms", "termsAndConditions", MAX_TEXTAREA_LENGTH],
    ["custom-css", "customCss", MAX_TEXTAREA_LENGTH],
    ["address-lookup", "addressLookupApiKey", MAX_INPUT_LENGTH],
  ] as const;

  it("renders each POST limit on its browser control", async () => {
    const pages = [
      "/admin/settings/advanced",
      "/admin/settings/emails/confirmation",
      "/admin/settings/embeds",
      "/admin/settings/emails",
      "/admin/settings/terms",
      "/admin/settings/appearance",
    ];
    const html = (
      await mapSequential(async (path: string) =>
        (await adminGet(path)).text(),
      )(pages)
    ).join("");
    for (const [, name, limit] of cases) {
      const control = html.match(
        new RegExp(`<(?:input|textarea)\\b[^>]*name="${name}"[^>]*>`),
      );
      assertStringIncludes(control?.[0] ?? "", `maxlength="${limit}"`, name);
    }
  });

  it("renders the listing defaults button text limit", async () => {
    const html = await (await adminGet("/admin/listing-defaults")).text();
    const control =
      html.match(/<input\b[^>]*name="bookNowText"[^>]*>/)?.[0] ?? "";
    assertStringIncludes(control, `maxlength="${MAX_INPUT_LENGTH}"`);
  });

  it("refuses crafted listing defaults button text past its browser limit", async () => {
    const { response } = await adminFormPost("/admin/listing-defaults", {
      bookNowText: "x".repeat(MAX_INPUT_LENGTH + 1),
    });
    expectFlash(
      response,
      expect.stringContaining(`${MAX_INPUT_LENGTH} characters or fewer`),
      false,
    );
  });

  for (const [route, name, limit] of cases) {
    it(`refuses a crafted ${name} past its browser limit`, async () => {
      const { response } = await adminFormPost(`/admin/settings/${route}`, {
        [name]: "x".repeat(limit + 1),
      });
      expectFlash(
        response,
        expect.stringContaining(`${limit} characters or fewer`),
        false,
      );
    });
  }

  const externalCallCases: readonly (readonly [string, string])[] = [
    ["stripe", "stripeSecretKey"],
    ["square", "squareAccessToken"],
    ["square", "squareLocationId"],
    ["square-webhook", "squareWebhookSignatureKey"],
    ["sumup", "sumupApiKey"],
    ["sumup", "sumupMerchantCode"],
    ["custom-domain", "customDomain"],
    ["host-subdomain", "subdomain"],
    ["listing-column-order", "columnOrder"],
    ["attendee-column-order", "columnOrder"],
  ];
  for (const [route, name] of externalCallCases) {
    it(`refuses oversized ${route} ${name} before external calls`, async () => {
      // Domain endpoints require the host domains capability before form checks run.
      using _env = withEnv({
        BUNNY_API_KEY: "test-key",
        BUNNY_DNS_ZONE_ID: "123",
        BUNNY_SCRIPT_ID: "456",
      });
      using fetch = stubFetch(new Error("Unexpected external call"));
      const { response } = await adminFormPost(`/admin/settings/${route}`, {
        [name]: `sk_test_${"x".repeat(MAX_INPUT_LENGTH)}`,
      });
      expectFlash(
        response,
        expect.stringContaining(`${MAX_INPUT_LENGTH} characters or fewer`),
        false,
      );
      expect(fetch.calls).toHaveLength(0);
    });
  }

  it("keeps a masked email key that exceeds the new limit", async () => {
    const oldKey = "x".repeat(MAX_INPUT_LENGTH + 1);
    await settings.update.email.apiKey(oldKey);
    const { response } = await adminFormPost("/admin/settings/email", {
      emailApiKey: MASK_SENTINEL,
      emailProvider: "resend",
    });
    expect(response.status).toBe(302);
    expect(settings.email.apiKey).toBe(oldKey);
  });

  it("accepts an email key exactly at the new limit", async () => {
    const key = "x".repeat(MAX_INPUT_LENGTH);
    await adminFormPost("/admin/settings/email", {
      emailApiKey: key,
      emailProvider: "resend",
    });
    expect(settings.email.apiKey).toBe(key);
  });

  it("refuses an oversized email key before any settings change", async () => {
    const { response } = await adminFormPost("/admin/settings/email", {
      emailApiKey: "x".repeat(251),
      emailProvider: "resend",
    });
    expectRedirectWithFlash(
      "/admin/settings/emails?form=settings-email#settings-email",
      expect.stringContaining("250"),
      false,
    )(response);
    expect(settings.email.provider).toBe("");
  });
});
