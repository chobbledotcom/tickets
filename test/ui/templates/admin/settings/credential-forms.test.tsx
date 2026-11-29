import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it as test } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { SMS_PASSPHRASE_MIN_LENGTH } from "#shared/sms/e2e.ts";
import { settingsForm } from "#templates/admin/settings/schema-form.tsx";
import type { AdvancedSettingsPageState } from "#templates/admin/settings-advanced.tsx";
import { advancedDefaultState } from "#test/ui/templates/admin/settings-advanced/state.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

type Updates = Partial<AdvancedSettingsPageState>;

const appleWallet = (updates: Updates = {}): string =>
  String(
    settingsForm(SETTINGS_FORMS.appleWallet, {
      ...advancedDefaultState,
      ...updates,
    }),
  );

const googleWallet = (updates: Updates = {}): string =>
  String(
    settingsForm(SETTINGS_FORMS.googleWallet, {
      ...advancedDefaultState,
      ...updates,
    }),
  );

const smsGateway = (updates: Updates = {}): string =>
  String(
    settingsForm(SETTINGS_FORMS.smsGateway, {
      ...advancedDefaultState,
      ...updates,
    }),
  );

const FALLING_BACK =
  " Currently using: Host wallet. Override below or leave empty to keep using host config.";
const OVERRIDING = " Overriding: Host wallet.";

describe("Apple Wallet form", () => {
  beforeAll(setupAdminPageTest);

  test("renders the pass type id and team id as capped text inputs", () => {
    const html = appleWallet({
      appleWalletPassTypeId: "pass.com.example.tickets",
      appleWalletTeamId: "ABC1234567",
    });

    expectIncludesAll(html, [
      `<input autocomplete="off" maxlength="${MAX_INPUT_LENGTH}" name="appleWalletPassTypeId" placeholder="pass.com.example.tickets" type="text" value="pass.com.example.tickets">`,
      `<input autocomplete="off" maxlength="${MAX_INPUT_LENGTH}" name="appleWalletTeamId" placeholder="ABC1234567" type="text" value="ABC1234567">`,
      "<label>Pass Type ID<input",
      "<label>Team ID<input",
    ]);
  });

  test("renders the three PEM secret fields textareas, empty until configured", () => {
    const html = appleWallet();

    for (const name of [
      "appleWalletSigningCert",
      "appleWalletSigningKey",
      "appleWalletWwdrCert",
    ]) {
      expectIncludesAll(html, [
        `maxlength="${MAX_TEXTAREA_LENGTH}" name="${name}"`,
        `name="${name}" placeholder="-----BEGIN`,
      ]);
    }
    expectIncludesAll(html, [
      "<label>Signing Certificate (PEM)<textarea",
      "<label>Signing Private Key (PEM)<textarea",
      "<label>WWDR Certificate (PEM)<textarea",
    ]);
    assert(!html.includes(MASK_SENTINEL));
  });

  test("masks every saved secret once the site has its own credentials", () => {
    const html = appleWallet({ appleWalletConfigured: true });

    expect(html.match(/<textarea[^>]*>/g)).toHaveLength(3);
    expect(
      html.match(new RegExp(`>${MASK_SENTINEL}</textarea>`, "g")),
    ).toHaveLength(3);
  });

  test("points its heading, action, and guide link at the Apple Wallet route", () => {
    expectIncludesAll(appleWallet(), [
      "<h2>Apple Wallet</h2>",
      'action="/admin/settings/apple-wallet"',
      'id="settings-apple-wallet"',
      'href="/admin/guide#apple-wallet"',
      "Save Apple Wallet Settings",
      "Add to Apple Wallet",
    ]);
  });

  test("ends the description with the host-config hint in both override states", () => {
    assertStringIncludes(
      appleWallet({ hostAppleWalletLabel: "Host wallet" }),
      `<a href="/admin/guide#apple-wallet">Setup guide</a>.${FALLING_BACK}</p>`,
    );
    assertStringIncludes(
      appleWallet({
        appleWalletConfigured: true,
        hostAppleWalletLabel: "Host wallet",
      }),
      `Setup guide</a>.${OVERRIDING}</p>`,
    );
  });
});

describe("Google Wallet form", () => {
  beforeAll(setupAdminPageTest);

  test("renders the issuer id and service account email as capped inputs", () => {
    const html = googleWallet({
      googleWalletIssuerId: "3388000000012345678",
      googleWalletServiceAccountEmail: "wallet@project.example.com",
    });

    expectIncludesAll(html, [
      `<input autocomplete="off" maxlength="${MAX_INPUT_LENGTH}" name="googleWalletIssuerId" placeholder="3388000000012345678" type="text" value="3388000000012345678">`,
      `<input autocomplete="off" maxlength="${MAX_INPUT_LENGTH}" name="googleWalletServiceAccountEmail" placeholder="wallet@project.iam.gserviceaccount.com" type="email" value="wallet@project.example.com">`,
      "<label>Issuer ID<input",
      "<label>Service Account Email<input",
    ]);
  });

  test("masks the saved service account key only when configured", () => {
    expectIncludesAll(googleWallet(), [
      "<label>Service Account Private Key (PEM)<textarea",
      `<textarea maxlength="${MAX_TEXTAREA_LENGTH}" name="googleWalletServiceAccountKey" placeholder="-----BEGIN PRIVATE KEY-----" rows="4"></textarea>`,
    ]);
    assertStringIncludes(
      googleWallet({ googleWalletConfigured: true }),
      `rows="4">${MASK_SENTINEL}</textarea>`,
    );
  });

  test("targets the Google Wallet route, guide, and save copy", () => {
    expectIncludesAll(googleWallet(), [
      "<h2>Google Wallet</h2>",
      'action="/admin/settings/google-wallet"',
      'id="settings-google-wallet"',
      'href="/admin/guide#google-wallet"',
      "Save Google Wallet Settings",
      "Google Wallet API enabled",
    ]);
  });

  test("carries the host-config hint in both override states", () => {
    assertStringIncludes(
      googleWallet({ hostGoogleWalletLabel: "Host wallet" }),
      `Setup guide</a>.${FALLING_BACK}</p>`,
    );
    assertStringIncludes(
      googleWallet({
        googleWalletConfigured: true,
        hostGoogleWalletLabel: "Host wallet",
      }),
      `Setup guide</a>.${OVERRIDING}</p>`,
    );
  });

  test("says nothing about host config when the host provides none", () => {
    for (const googleWalletConfigured of [false, true]) {
      assertStringIncludes(
        googleWallet({ googleWalletConfigured }),
        "Setup guide</a>.</p>",
      );
    }
  });
});

describe("SMS gateway form", () => {
  beforeAll(setupAdminPageTest);

  test("renders the username and server url inputs with their values", () => {
    const html = smsGateway({
      smsGatewayBaseUrl: "https://api.sms-gate.example",
      smsGatewayUsername: "cloud-admin",
    });

    expectIncludesAll(html, [
      `<input autocomplete="off" maxlength="${MAX_INPUT_LENGTH}" name="smsGatewayUsername" placeholder="Cloud username from the SMS Gateway app" type="text" value="cloud-admin">`,
      `<input autocomplete="off" maxlength="${MAX_INPUT_LENGTH}" name="smsGatewayBaseUrl" placeholder="https://api.sms-gate.app" type="url" value="https://api.sms-gate.example">`,
      "Phone app username",
      "Server URL",
    ]);
  });

  test("requires a long enough passphrase for a new encryption key", () => {
    expectIncludesAll(smsGateway(), [
      "End-to-end key (passphrase)",
      `<input autocomplete="off" minlength="${SMS_PASSPHRASE_MIN_LENGTH}" maxlength="${MAX_INPUT_LENGTH}" name="smsGatewayPassphrase" placeholder="At least 12 characters" type="password">`,
      '<small class="prose">This passphrase is the <strong>only</strong> thing',
    ]);
  });

  test("masks every stored secret: passphrase, password, and webhook", () => {
    const html = smsGateway({
      smsGatewayPassphraseConfigured: true,
      smsGatewayPasswordConfigured: true,
      smsGatewayWebhookConfigured: true,
    });

    expectIncludesAll(html, [
      `<input autocomplete="off" minlength="${SMS_PASSPHRASE_MIN_LENGTH}" maxlength="${MAX_INPUT_LENGTH}" name="smsGatewayPassphrase" placeholder="At least 12 characters" type="password" value="${MASK_SENTINEL}">`,
      `maxlength="${MAX_INPUT_LENGTH}" name="smsGatewayPassword" placeholder="Cloud password from the SMS Gateway app" type="password" value="${MASK_SENTINEL}"`,
      `maxlength="${MAX_INPUT_LENGTH}" name="smsGatewayWebhookSecret" placeholder="For delivery reports + replies" type="password" value="${MASK_SENTINEL}"`,
      "Phone app password",
      "Webhook signing secret",
    ]);
  });

  test("leaves every secret blank when nothing is stored yet", () => {
    const html = smsGateway();

    assert(!html.includes(MASK_SENTINEL));
    assertStringIncludes(
      html,
      `name="smsGatewayPassword" placeholder="Cloud password from the SMS Gateway app" type="password">`,
    );
  });

  test("posts to the sms gateway route with its guide link and webhook note", () => {
    expectIncludesAll(smsGateway(), [
      "<h2>SMS Gateway</h2>",
      'action="/admin/settings/sms-gateway"',
      'id="settings-sms-gateway"',
      "Save SMS Gateway",
      'href="/admin/guide#sms"',
      '</label><p class="prose">To receive delivery reports and replies',
    ]);
  });
});
