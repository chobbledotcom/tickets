import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import type {
  EmailTemplateTab,
  SettingsPageKey,
} from "#shared/settings/pages.ts";
import { SMS_PASSPHRASE_MIN_LENGTH } from "#shared/sms/e2e.ts";
import type { AdvancedSettingsPageState } from "#templates/admin/settings/advanced-state.ts";
import { LogisticsRunSheetTemplateForm } from "#templates/admin/settings/logistics-run-sheet.tsx";
import { adminSettingsPage } from "#templates/admin/settings/pages.tsx";
import { defaultSettingsState } from "#test/ui/templates/admin/settings-state.ts";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { advancedDefaultState } from "./state.ts";

const render = (
  page: SettingsPageKey,
  updates: Partial<AdvancedSettingsPageState> = {},
  emailTab: EmailTemplateTab = "confirmation",
): string =>
  adminSettingsPage(
    OWNER_SESSION,
    page,
    {
      advanced: { ...advancedDefaultState, ...updates },
      settings: defaultSettingsState(),
    },
    emailTab,
  );

describe("adminSettingsPage", () => {
  beforeAll(setupAdminPageTest);

  it("renders the SMS gateway card with current values", () => {
    const html = render("smsGateway", {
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
    const html = render("smsGateway", {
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
    const html = render("advanced", {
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
    const html = render("advanced");
    assert(!html.includes("Send Test Email"));
  });

  it("uses business email as from address placeholder", () => {
    const html = render("advanced", { businessEmail: "biz@example.com" });
    assertStringIncludes(html, 'placeholder="biz@example.com"');
  });

  it("uses default placeholder when no business email", () => {
    const html = render("advanced");
    assertStringIncludes(html, 'placeholder="tickets@yourdomain.com"');
  });

  it("shows host email label when hostEmailLabel is set", () => {
    const html = render("advanced", {
      hostEmailLabel: "Host Resend (noreply@example.com)",
    });
    assertStringIncludes(html, "Host Resend (noreply@example.com)");
  });

  it("shows None disabled when no hostEmailLabel set", () => {
    const html = render("advanced");
    assertStringIncludes(html, "None (disabled)");
  });

  it("shows tabs for confirmation and admin email templates", () => {
    const confirmation = render("emailTemplates");
    expectIncludesAll(confirmation, [
      "<h1>Email templates</h1>",
      'class="entity-tabs"',
      'href="/admin/settings/email-templates"',
      'href="/admin/settings/email-templates/admin"',
      'id="settings-email-tpl-confirmation"',
    ]);
    assert(!confirmation.includes('id="settings-email-tpl-admin"'));

    const admin = render("emailTemplates", {}, "admin");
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
