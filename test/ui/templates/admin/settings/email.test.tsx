import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { EmailNotificationsForm } from "#templates/admin/settings/email.tsx";
import { advancedDefaultState } from "#test/ui/templates/admin/settings-advanced/state.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

describe("EmailNotificationsForm", () => {
  beforeAll(setupAdminPageTest);

  it("renders provider choices with the host label as the none option", () => {
    const html = String(
      EmailNotificationsForm({
        ...advancedDefaultState,
        emailProvider: "resend",
        hostEmailLabel: "Host email",
      }),
    );

    expectIncludesAll(html, [
      "Email Provider",
      'data-sender-error="Please enter a valid email address"',
      '<select name="emailProvider">',
      '<option selected value="resend">Resend</option>',
      '<option value="">Host email</option>',
      '<option value="mailgun-eu">Mailgun (EU)</option>',
    ]);
  });

  it("falls back to the none option when no host email exists", () => {
    const html = String(EmailNotificationsForm(advancedDefaultState));

    assertStringIncludes(
      html,
      '<option selected value="">None (disabled)</option>',
    );
  });

  it("masks a stored API key and shows the saved from address", () => {
    const html = String(
      EmailNotificationsForm({
        ...advancedDefaultState,
        businessEmail: "owner@site.example",
        emailApiKeyConfigured: true,
        emailFromAddress: "tickets@site.example",
      }),
    );

    expectIncludesAll(html, [
      `<input autocomplete="off" maxlength="${MAX_INPUT_LENGTH}" name="emailApiKey" placeholder="Enter API key" type="password" value="${MASK_SENTINEL}">`,
      `<input autocomplete="email" inputmode="email" maxlength="${MAX_INPUT_LENGTH}" name="emailFromAddress" placeholder="owner@site.example" type="text" value="tickets@site.example">`,
      "API Key",
      "From Address",
    ]);
  });

  it("leaves the API key blank and hints the from address fallback", () => {
    const html = String(EmailNotificationsForm(advancedDefaultState));

    expectIncludesAll(html, [
      `<input autocomplete="off" maxlength="${MAX_INPUT_LENGTH}" name="emailApiKey" placeholder="Enter API key" type="password">`,
      `name="emailFromAddress" placeholder="tickets@yourdomain.com" type="text" value=""`,
    ]);
  });

  it("offers the send-test form only once a provider is chosen", () => {
    const off = String(EmailNotificationsForm(advancedDefaultState));
    assert(!off.includes('action="/admin/settings/email/test"'));

    const on = String(
      EmailNotificationsForm({
        ...advancedDefaultState,
        emailProvider: "postmark",
      }),
    );
    expectIncludesAll(on, [
      'action="/admin/settings/email/test"',
      'id="settings-email-test"',
      'class="secondary"',
      "Send Test Email",
    ]);
  });

  it("posts to the email settings route with its save button", () => {
    const html = String(EmailNotificationsForm(advancedDefaultState));

    expectIncludesAll(html, [
      "Email Notifications",
      'action="/admin/settings/email"',
      'id="settings-email"',
      "Save Email Settings",
      ' <a href="/admin/guide#email">',
    ]);
  });
});
