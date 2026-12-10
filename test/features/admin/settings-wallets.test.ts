import { expect } from "@std/expect";
import { beforeEach, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import {
  expectFlashRedirect,
  expectHtml,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { generateGoogleTestCreds } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  configureGoogleWallet,
  setGoogleWalletEnvVars,
} from "#test-utils/google-wallet.ts";
import { awaitTestRequest, mockFormRequest } from "#test-utils/mocks.ts";
import { loginAsAdmin } from "#test-utils/session.ts";

describeWithEnv("POST /admin/settings/google-wallet", { db: true }, () => {
  beforeEach(() => {
    // Pre-build the once()-cached test credentials so no single test pays
    // the keygen cost mid-assertion.
    generateGoogleTestCreds();
  });

  /** A valid Google Wallet form; each validation case blanks or breaks one
   *  field so only that field's message can be the reason for the refusal. */
  const validWalletForm = () => ({
    googleWalletIssuerId: "1234567890",
    googleWalletServiceAccountEmail: "test@test.iam.gserviceaccount.com",
    googleWalletServiceAccountKey: generateGoogleTestCreds().serviceAccountKey,
  });

  const REFUSED_WALLET_FORMS: {
    name: string;
    field: keyof ReturnType<typeof validWalletForm>;
    value: string;
    message: string;
  }[] = [
    {
      field: "googleWalletIssuerId",
      message: "Issuer ID is required",
      name: "requires Issuer ID",
      value: "",
    },
    {
      field: "googleWalletServiceAccountEmail",
      message: "Service account email is required",
      name: "requires Service Account Email",
      value: "",
    },
    {
      field: "googleWalletServiceAccountKey",
      message: "Service account private key is required",
      name: "requires private key on initial setup",
      value: "",
    },
    {
      field: "googleWalletServiceAccountKey",
      message: "Service account private key is not a valid PEM private key",
      name: "rejects invalid PEM private key",
      value: "not a valid key",
    },
  ];

  for (const { name, field, value, message } of REFUSED_WALLET_FORMS) {
    it(name, async () => {
      const { cookie, csrfToken } = await loginAsAdmin();

      const response = await handleRequest(
        mockFormRequest(
          "/admin/settings/google-wallet",
          { ...validWalletForm(), [field]: value, csrfToken },
          cookie,
        ),
      );

      await expectFlashRedirect(
        "/admin/settings?theme=messages&form=settings-google-wallet#settings-google-wallet",
        expect.stringContaining(message),
        false,
      )(response);
    });
  }

  it("saves all settings successfully", async () => {
    const { cookie, csrfToken } = await loginAsAdmin();

    const response = await handleRequest(
      mockFormRequest(
        "/admin/settings/google-wallet",
        { ...validWalletForm(), csrfToken },
        cookie,
      ),
    );

    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-google-wallet#settings-google-wallet",
      "Google Wallet settings updated",
    )(response);

    expect(settings.googleWallet.hasConfig).toBe(true);
    expect(settings.googleWallet.issuerId).toBe(
      validWalletForm().googleWalletIssuerId,
    );
    expect(settings.googleWallet.serviceAccountEmail).toBe(
      validWalletForm().googleWalletServiceAccountEmail,
    );
  });

  it("clears all settings when everything is empty", async () => {
    await configureGoogleWallet();
    expect(settings.googleWallet.hasConfig).toBe(true);

    const { cookie, csrfToken } = await loginAsAdmin();
    const response = await handleRequest(
      mockFormRequest(
        "/admin/settings/google-wallet",
        {
          csrfToken,
          googleWalletIssuerId: "",
          googleWalletServiceAccountEmail: "",
          googleWalletServiceAccountKey: "",
        },
        cookie,
      ),
    );

    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-google-wallet#settings-google-wallet",
      "Google Wallet configuration cleared",
    )(response);
    expect(settings.googleWallet.hasDbConfig).toBe(false);
    expect(settings.googleWallet.issuerId).toBe("");
    expect(settings.googleWallet.serviceAccountEmail).toBe("");
    expect(settings.googleWallet.serviceAccountKey).toBe("");
  });

  it("shows Google Wallet section with values when configured", async () => {
    await configureGoogleWallet();
    const { cookie } = await loginAsAdmin();
    const response = await awaitTestRequest("/admin/settings?theme=messages", {
      cookie,
    });
    const body = await response.text();
    expectIncludesAll(body, [
      "Google Wallet",
      "googleWalletIssuerId",
      "1234567890",
      "test@test-project.iam.gserviceaccount.com",
      // Secret is masked
      "••••••••",
    ]);
  });
});

describeWithEnv(
  "settings page Google Wallet host labels",
  {
    db: true,
    env: {
      GOOGLE_WALLET_ISSUER_ID: undefined,
      GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: undefined,
      GOOGLE_WALLET_SERVICE_ACCOUNT_KEY: undefined,
    },
  },
  () => {
    beforeEach(() => {
      generateGoogleTestCreds();
    });

    it("settings page shows host Google Wallet label when env vars configured", async () => {
      using _env = setGoogleWalletEnvVars();
      const { cookie } = await loginAsAdmin();
      const response = await awaitTestRequest(
        "/admin/settings?theme=messages",
        {
          cookie,
        },
      );
      await expectHtml(response, {
        contains: ["Host env (9876543210)", "Currently using"],
      });
    });

    it("settings page shows overriding label when both DB and env configured", async () => {
      using _env = setGoogleWalletEnvVars();
      await configureGoogleWallet();
      const { cookie } = await loginAsAdmin();
      const response = await awaitTestRequest(
        "/admin/settings?theme=messages",
        {
          cookie,
        },
      );
      await expectHtml(response, {
        contains: ["Host env (9876543210)", "Overriding"],
      });
    });
  },
);
