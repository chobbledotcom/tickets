import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { LogisticsRunSheetTemplateForm } from "#features/logistics/run-sheet-template.tsx";
import type { AdvancedSettingsPageState } from "#features/settings/advanced-state.ts";
import { adminSettingsPage } from "#features/settings/pages.tsx";
import { SMS_PASSPHRASE_MIN_LENGTH } from "#features/sms/e2e.ts";
import type {
  SettingsEmailTab,
  SettingsPageKey,
} from "#shared/settings/pages.ts";
import { defaultSettingsState } from "#test/features/settings/templates/state.ts";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { advancedDefaultState } from "./state.ts";

const render = (
  page: SettingsPageKey,
  updates: Partial<AdvancedSettingsPageState> = {},
  emailTab: SettingsEmailTab = "business",
): string =>
  withOwnerRole(() =>
    adminSettingsPage(
      page,
      {
        advanced: { ...advancedDefaultState, ...updates },
        settings: defaultSettingsState(),
      },
      emailTab,
    ),
  );

describe("adminSettingsPage", () => {
  beforeAll(setupAdminPageTest);

  it("renders the SMS gateway card with current values", () => {
    const html = render("advanced", {
      smsGatewayBaseUrl: "https://sms.example.com",
      smsGatewayUsername: "myuser",
    });
    expectIncludesAll(html, [
      "SMS Gateway",
      'name="smsGatewayUsername"',
      "myuser",
      "https://sms.example.com",
      `minlength="${SMS_PASSPHRASE_MIN_LENGTH}"`,
    ]);
  });

  it("masks the SMS gateway secrets when configured", () => {
    const html = render("advanced", {
      smsGatewayPassphraseConfigured: true,
      smsGatewayPasswordConfigured: true,
      smsGatewayWebhookConfigured: true,
    });
    expectIncludesAll(html, [
      'name="smsGatewayPassword"',
      'name="smsGatewayPassphrase"',
      'name="smsGatewayWebhookSecret"',
      MASK_SENTINEL,
    ]);
  });

  it("shows email provider selection when configured", () => {
    const html = render("emails", {
      emailFromAddress: "from@test.com",
      emailProvider: "resend",
    });
    expectIncludesAll(html, [
      'value="resend"',
      "Send Test Email",
      'value="from@test.com"',
    ]);
  });

  it("hides test button when no email provider configured", () => {
    const html = render("emails");
    assert(!html.includes("Send Test Email"));
  });

  it("uses business email as from address placeholder", () => {
    const html = render("emails", { businessEmail: "biz@example.com" });
    assertStringIncludes(html, 'placeholder="biz@example.com"');
  });

  it("uses default placeholder when no business email", () => {
    const html = render("emails");
    assertStringIncludes(html, 'placeholder="tickets@yourdomain.com"');
  });

  it("shows host email label when hostEmailLabel is set", () => {
    const html = render("emails", {
      hostEmailLabel: "Host Resend (noreply@example.com)",
    });
    assertStringIncludes(html, "Host Resend (noreply@example.com)");
  });

  it("shows None disabled when no hostEmailLabel set", () => {
    const html = render("emails");
    assertStringIncludes(html, "None (disabled)");
  });

  it("shows tabs for business email, email templates, and bulk email", () => {
    const business = render("emails");
    expectIncludesAll(business, [
      "<h1>Emails</h1>",
      'class="entity-tabs"',
      'href="/admin/settings/emails"',
      'href="/admin/settings/emails/confirmation"',
      'href="/admin/settings/emails/admin"',
      'href="/admin/emails"',
      'id="settings-business-email"',
    ]);
    assert(!business.includes('id="settings-email-tpl-confirmation"'));

    const confirmation = render("emails", {}, "confirmation");
    assertStringIncludes(confirmation, 'id="settings-email-tpl-confirmation"');
    assert(!confirmation.includes('id="settings-email-tpl-admin"'));

    const admin = render("emails", {}, "admin");
    assertStringIncludes(admin, 'id="settings-email-tpl-admin"');
    assert(!admin.includes('id="settings-email-tpl-confirmation"'));
  });

  it("shows the careful-changes warning only on the Advanced page", () => {
    const warning = "Be careful changing settings on this page";
    assertStringIncludes(render("advanced"), warning);
    assert(!render("payment").includes(warning));
    assert(!render("appearance").includes(warning));
  });

  it("shows the link back to settings", () => {
    const html = render("payment");
    assertStringIncludes(html, 'href="/admin/settings"');
  });

  it("shows subdomain preview confirmation when subdomainPreview is set", () => {
    const html = render("domains", {
      bunnyDnsEnabled: true,
      bunnyDnsSubdomainSuffix: ".tickets.example.com",
      subdomainPreview: "mylisting",
      subdomainPreviewFullDomain: "mylisting.tickets.example.com",
    });
    expectIncludesAll(html, [
      "mylisting.tickets.example.com",
      "is free.",
      'name="save"',
      "Register this subdomain",
      'value="mylisting"',
    ]);
  });

  it("custom domain form warns Square users about the webhook URL", () => {
    const html = render("domains", {
      bunnyCdnEnabled: true,
      existingPaymentProvider: "square",
    });
    expectIncludesAll(html, [
      "Changing your domain changes your payment webhook",
      'href="/admin/settings/payment#settings-square-webhook"',
    ]);
  });

  it("subdomain form warns Stripe users about the webhook URL", () => {
    const html = render("domains", {
      bunnyDnsEnabled: true,
      existingPaymentProvider: "stripe",
    });
    expectIncludesAll(html, [
      "Changing your domain changes your payment webhook",
      'href="/admin/settings/payment#settings-stripe"',
    ]);
  });

  it("does not warn about webhooks for providers without webhooks", () => {
    const html = render("domains", {
      bunnyCdnEnabled: true,
      bunnyDnsEnabled: true,
      existingPaymentProvider: "sumup",
    });
    assert(!html.includes("Changing your domain changes your payment webhook"));
  });

  it("renders the run sheet template boxes", () => {
    const html = String(
      LogisticsRunSheetTemplateForm({
        logisticsRunSheetBody: "",
        logisticsRunSheetHeading: "",
      }),
    );
    expectIncludesAll(html, [
      'id="settings-logistics-run-sheet"',
      "Logistics run sheet template",
      'name="heading"',
      'name="body"',
      "Edit default template",
      'action="/admin/settings/logistics-run-sheet"',
    ]);
  });

  it("shows the saved run sheet templates in the boxes", () => {
    const html = String(
      LogisticsRunSheetTemplateForm({
        logisticsRunSheetBody:
          "{% for booking in day.bookings %}{{ booking.name }}{% endfor %}",
        logisticsRunSheetHeading: "{{ relative }}",
      }),
    );

    expectIncludesAll(html, [
      "{% for booking in day.bookings %}",
      "{{ relative }}",
    ]);
  });
});
