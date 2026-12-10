import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import type { SettingsGroupKey } from "#shared/admin-surface/settings-groups.ts";
import { SMS_PASSPHRASE_MIN_LENGTH } from "#shared/sms/e2e.ts";
import type { AdvancedSettingsPageState } from "#templates/admin/settings-advanced.tsx";
import { adminSettingsThemePage } from "#templates/admin/settings-theme.tsx";
import { defaultSettingsState } from "#test/ui/templates/admin/settings-state.ts";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { featureSetting, withSetting } from "#test-utils/settings.ts";
import { advancedDefaultState } from "./state.ts";

const render = (
  theme: SettingsGroupKey,
  updates: Partial<AdvancedSettingsPageState> = {},
): string =>
  adminSettingsThemePage(OWNER_SESSION, theme, {
    advanced: { ...advancedDefaultState, ...updates },
    settings: defaultSettingsState(),
  });

describe("adminSettingsThemePage", () => {
  beforeAll(setupAdminPageTest);

  it("renders the SMS gateway card with current values", () => {
    const html = render("messages", {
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
    const html = render("messages", {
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
    const html = render("messages", {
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
    const html = render("messages");
    assert(!html.includes("Send Test Email"));
  });

  it("uses business email as from address placeholder", () => {
    const html = render("messages", { businessEmail: "biz@example.com" });
    assertStringIncludes(html, 'placeholder="biz@example.com"');
  });

  it("uses default placeholder when no business email", () => {
    const html = render("messages");
    assertStringIncludes(html, 'placeholder="tickets@yourdomain.com"');
  });

  it("shows host email label when hostEmailLabel is set", () => {
    const html = render("messages", {
      hostEmailLabel: "Host Resend (noreply@example.com)",
    });
    assertStringIncludes(html, "Host Resend (noreply@example.com)");
  });

  it("shows None disabled when no hostEmailLabel set", () => {
    const html = render("messages");
    assertStringIncludes(html, "None (disabled)");
  });

  it("names the theme that the page shows", () => {
    const html = render("messages");
    assertStringIncludes(html, ">Messages and Tickets</h1>");
  });

  it("shows a tab strip for a theme with linked pages", () => {
    const html = render("care");
    expectIncludesAll(html, [
      'class="entity-tabs"',
      "Account and Site Care",
      'href="/admin/privacy"',
      'href="/admin/backup"',
      'href="/admin/debug"',
    ]);
  });

  it("shows a tab strip for a theme with two linked pages", async () => {
    await withSetting(featureSetting(), () => {
      const html = render("offerings");
      expectIncludesAll(html, [
        'class="entity-tabs"',
        'href="/admin/listing-defaults"',
        'href="/admin/settings/statuses"',
      ]);
    });
  });

  it("keeps the Offerings page heading and tab label", () => {
    const html = render("offerings");
    expectIncludesAll(html, ["<h1>Site Features</h1>", "Site Features"]);
  });

  it("names the Bulk Email tab on the Messages theme", () => {
    const html = render("messages");
    expectIncludesAll(html, [
      'class="entity-tabs"',
      'href="/admin/emails"',
      "Bulk Email",
    ]);
  });

  it("hides the run sheet while logistics is off", () => {
    const html = render("bookings");
    assert(!html.includes("settings-logistics-run-sheet"));
    assert(!html.includes("Logistics run sheet template"));
  });

  it("shows warning about careful changes", () => {
    const html = render("money");
    assertStringIncludes(html, "Be careful changing settings on this page");
  });

  it("shows breadcrumb back to settings", () => {
    const html = render("money");
    assertStringIncludes(html, 'href="/admin/settings"');
  });

  it("shows subdomain preview confirmation when subdomainPreview is set", () => {
    const html = render("address", {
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
    const html = render("address", {
      bunnyCdnEnabled: true,
      existingPaymentProvider: "square",
    });
    expectIncludesAll(html, [
      "Changing your domain changes your payment webhook",
      'href="/admin/settings#settings-square-webhook"',
    ]);
  });

  it("subdomain form warns Stripe users about the webhook URL", () => {
    const html = render("address", {
      bunnyDnsEnabled: true,
      existingPaymentProvider: "stripe",
    });
    expectIncludesAll(html, [
      "Changing your domain changes your payment webhook",
      'href="/admin/settings#settings-stripe"',
    ]);
  });

  it("does not warn about webhooks for providers without webhooks", () => {
    const html = render("address", {
      bunnyCdnEnabled: true,
      bunnyDnsEnabled: true,
      existingPaymentProvider: "sumup",
    });
    assert(!html.includes("Changing your domain changes your payment webhook"));
  });

  it("shows the run sheet template boxes only while logistics is on", () => {
    const shown = render("bookings", { logisticsEnabled: true });
    expectIncludesAll(shown, [
      'id="settings-logistics-run-sheet"',
      "Logistics run sheet template",
      'name="heading"',
      'name="body"',
      // The built-in template sits behind each box, ready to fill in.
      "Edit default template",
      'action="/admin/settings/logistics-run-sheet"',
    ]);
  });

  it("shows the saved run sheet templates in the boxes", () => {
    const html = render("bookings", {
      logisticsEnabled: true,
      logisticsRunSheetBody:
        "{% for booking in day.bookings %}{{ booking.name }}{% endfor %}",
      logisticsRunSheetHeading: "{{ relative }}",
    });

    expectIncludesAll(html, [
      "{% for booking in day.bookings %}",
      "{{ relative }}",
    ]);
  });
});
