import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { expectFlashRedirect } from "#test-utils/assertions.ts";
import {
  configureAppleWallet,
  generateTestCerts,
  getMismatchedAppleWalletKey,
} from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  nonRsaCertificatePem,
  pemFor,
  rsaPrivateKey,
} from "#test-utils/der.ts";
import { withEnv } from "#test-utils/env.ts";
import { mockFormRequest } from "#test-utils/mocks.ts";
import { adminGet, testCookie, testCsrfToken } from "#test-utils/session.ts";

/** Reuse cached certs for all wallet configuration */
const testCerts = generateTestCerts();
const unusableRsaKey = pemFor("RSA PRIVATE KEY", rsaPrivateKey());

/** Submit Apple Wallet settings form with overrides applied to valid defaults */
const submitWalletSettingsForm = async (
  overrides: Record<string, string> = {},
) => {
  const defaults: Record<string, string> = {
    appleWalletPassTypeId: "pass.com.test",
    appleWalletSigningCert: testCerts.signingCert,
    appleWalletSigningKey: testCerts.signingKey,
    appleWalletTeamId: "TESTTEAM01",
    appleWalletWwdrCert: testCerts.wwdrCert,
    csrfToken: await testCsrfToken(),
  };
  return handleRequest(
    mockFormRequest(
      "/admin/settings/apple-wallet",
      { ...defaults, ...overrides },
      await testCookie(),
    ),
  );
};

describeWithEnv("POST /admin/settings/apple-wallet", { db: true }, () => {
  it("requires Pass Type ID", async () => {
    const response = await submitWalletSettingsForm({
      appleWalletPassTypeId: "",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining("Pass Type ID is required"),
      false,
    )(response);
  });

  it("requires Team ID", async () => {
    const response = await submitWalletSettingsForm({
      appleWalletTeamId: "",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining("Team ID is required"),
      false,
    )(response);
  });

  it("rejects a short-id field past the input length", async () => {
    // The wallet's id fields are short single-line values, so the server
    // carries the single-line cap past any crafted POST.
    const response = await submitWalletSettingsForm({
      appleWalletPassTypeId: "p".repeat(251),
      appleWalletTeamId: "TEAM123456",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      "Pass Type ID must be 250 characters or fewer",
      false,
    )(response);
  });

  it("rejects a provided secret past the textarea length", async () => {
    // A secret longer than the textarea cap cannot be a real PEM upload, so
    // the wallet refuses it rather than storing the paste error.
    const response = await submitWalletSettingsForm({
      appleWalletPassTypeId: "pass.com.test",
      appleWalletSigningCert: "c".repeat(10_241),
      appleWalletTeamId: "TEAM123456",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      "Signing Certificate (PEM) must be 10240 characters or fewer",
      false,
    )(response);
  });

  it("does not clear the config when only Pass Type ID is empty", async () => {
    await configureAppleWallet();
    const response = await submitWalletSettingsForm({
      appleWalletPassTypeId: "",
      appleWalletSigningCert: "",
      appleWalletSigningKey: "",
      appleWalletWwdrCert: "",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining("Pass Type ID is required"),
      false,
    )(response);
    expect(settings.appleWallet.hasConfig).toBe(true);
  });

  it("does not clear the config when IDs are still set", async () => {
    await configureAppleWallet();
    const response = await submitWalletSettingsForm({
      appleWalletSigningCert: "",
      appleWalletSigningKey: "",
      appleWalletWwdrCert: "",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      "Apple Wallet settings updated",
    )(response);
    expect(settings.appleWallet.hasConfig).toBe(true);
  });

  it("requires signing certificate on initial setup", async () => {
    const response = await submitWalletSettingsForm({
      appleWalletSigningCert: "",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining("Signing certificate is required"),
      false,
    )(response);
  });

  it("requires signing key on initial setup", async () => {
    const response = await submitWalletSettingsForm({
      appleWalletSigningKey: "",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining("Signing private key is required"),
      false,
    )(response);
  });

  it("requires WWDR certificate on initial setup", async () => {
    const response = await submitWalletSettingsForm({
      appleWalletWwdrCert: "",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining("WWDR certificate is required"),
      false,
    )(response);
  });

  it("rejects invalid PEM signing certificate", async () => {
    const response = await submitWalletSettingsForm({
      appleWalletSigningCert: "not a valid cert",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining(
        "Signing certificate is not a valid PEM certificate",
      ),
      false,
    )(response);
  });

  it("rejects invalid PEM signing key", async () => {
    const response = await submitWalletSettingsForm({
      appleWalletSigningKey: "not a valid key",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining(
        "Signing private key is not a valid PEM private key",
      ),
      false,
    )(response);
  });

  it("rejects a structurally valid signing key with unusable RSA values", async () => {
    const response = await submitWalletSettingsForm({
      appleWalletSigningKey: unusableRsaKey,
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining(
        "Signing private key is not a valid PEM private key",
      ),
      false,
    )(response);
  });

  it("rejects an unusable retained signing key", async () => {
    await configureAppleWallet();
    await settings.update.appleWallet.signingKey(unusableRsaKey);
    const response = await submitWalletSettingsForm({
      appleWalletSigningCert: MASK_SENTINEL,
      appleWalletSigningKey: MASK_SENTINEL,
      appleWalletWwdrCert: MASK_SENTINEL,
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining(
        "Signing private key is not a valid PEM private key",
      ),
      false,
    )(response);
    expect(settings.appleWallet.signingKey).toBe(unusableRsaKey);
  });

  it("rejects invalid PEM WWDR certificate", async () => {
    const response = await submitWalletSettingsForm({
      appleWalletWwdrCert: "not a valid cert",
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining(
        "WWDR certificate is not a valid PEM certificate",
      ),
      false,
    )(response);
  });

  it("accepts a non-RSA WWDR intermediate", async () => {
    const wwdrCert = nonRsaCertificatePem();
    const response = await submitWalletSettingsForm({
      appleWalletWwdrCert: wwdrCert,
    });
    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      "Apple Wallet settings updated",
    )(response);
    expect(settings.appleWallet.wwdrCert).toBe(wwdrCert.trim());
  });

  it("rejects a new signing key that does not match the saved certificate", async () => {
    await configureAppleWallet();

    const response = await submitWalletSettingsForm({
      appleWalletSigningCert: MASK_SENTINEL,
      appleWalletSigningKey: getMismatchedAppleWalletKey(),
      appleWalletWwdrCert: MASK_SENTINEL,
    });

    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining(
        "Signing certificate and private key do not match",
      ),
      false,
    )(response);
    expect(settings.appleWallet.passTypeId).toBe("pass.com.test.tickets");
    expect(settings.appleWallet.signingKey).toBe(testCerts.signingKey);
  });

  it("rejects a new signing certificate that does not match the saved key", async () => {
    await configureAppleWallet();
    await Promise.all([
      settings.update.appleWallet.signingCert("saved certificate"),
      settings.update.appleWallet.signingKey(getMismatchedAppleWalletKey()),
    ]);

    const response = await submitWalletSettingsForm({
      appleWalletSigningCert: testCerts.signingCert,
      appleWalletSigningKey: MASK_SENTINEL,
      appleWalletWwdrCert: MASK_SENTINEL,
    });

    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      expect.stringContaining(
        "Signing certificate and private key do not match",
      ),
      false,
    )(response);
    expect(settings.appleWallet.signingCert).toBe("saved certificate");
    expect(settings.appleWallet.signingKey).toBe(getMismatchedAppleWalletKey());
  });

  it("saves all settings successfully", async () => {
    const response = await submitWalletSettingsForm({
      appleWalletPassTypeId: "pass.com.test.tickets",
    });

    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      "Apple Wallet settings updated",
    )(response);

    expect(settings.appleWallet.hasConfig).toBe(true);
    expect(settings.appleWallet.passTypeId).toBe("pass.com.test.tickets");
    expect(settings.appleWallet.teamId).toBe("TESTTEAM01");
  });

  it("clears all settings when everything is empty", async () => {
    await configureAppleWallet();
    expect(settings.appleWallet.hasConfig).toBe(true);

    const response = await submitWalletSettingsForm({
      appleWalletPassTypeId: "",
      appleWalletSigningCert: "",
      appleWalletSigningKey: "",
      appleWalletTeamId: "",
      appleWalletWwdrCert: "",
    });

    await expectFlashRedirect(
      "/admin/settings?theme=messages&form=settings-apple-wallet#settings-apple-wallet",
      "Apple Wallet configuration cleared",
    )(response);
    expect(settings.appleWallet.hasConfig).toBe(false);
    expect(settings.appleWallet.passTypeId).toBe("");
    expect(settings.appleWallet.teamId).toBe("");
    expect(settings.appleWallet.signingCert).toBe("");
    expect(settings.appleWallet.signingKey).toBe("");
    expect(settings.appleWallet.wwdrCert).toBe("");
  });

  it("shows Apple Wallet section with masked values when configured", async () => {
    await configureAppleWallet();
    const response = await adminGet("/admin/settings?theme=messages");
    const body = await response.text();
    // Section exists
    assertStringIncludes(body, "Apple Wallet");
    assertStringIncludes(body, "appleWalletPassTypeId");
    // Configured values shown
    assertStringIncludes(body, "pass.com.test.tickets");
    assertStringIncludes(body, "TESTTEAM01");
    // Secrets are masked
    assertStringIncludes(body, "••••••••");
  });
});

/** Set all Apple Wallet env vars for the returned scope. */
const setWalletEnvVars = () =>
  withEnv({
    APPLE_WALLET_PASS_TYPE_ID: "pass.com.env.tickets",
    APPLE_WALLET_SIGNING_CERT: testCerts.signingCert,
    APPLE_WALLET_SIGNING_KEY: testCerts.signingKey,
    APPLE_WALLET_TEAM_ID: "ENVTEAM001",
    APPLE_WALLET_WWDR_CERT: testCerts.wwdrCert,
  });

describeWithEnv(
  "appleWallet.getHostConfig",
  {
    env: {
      APPLE_WALLET_PASS_TYPE_ID: undefined,
      APPLE_WALLET_SIGNING_CERT: undefined,
      APPLE_WALLET_SIGNING_KEY: undefined,
      APPLE_WALLET_TEAM_ID: undefined,
      APPLE_WALLET_WWDR_CERT: undefined,
    },
  },
  () => {
    it("returns null when no env vars are set", () => {
      expect(settings.appleWallet.hostConfig).toBeNull();
    });

    it("returns null when only some env vars are set", () => {
      Deno.env.set("APPLE_WALLET_PASS_TYPE_ID", "pass.com.test");
      Deno.env.set("APPLE_WALLET_TEAM_ID", "TEAM01");
      expect(settings.appleWallet.hostConfig).toBeNull();
    });

    it("returns config when all env vars are set", () => {
      using _env = setWalletEnvVars();
      const config = settings.appleWallet.hostConfig;
      expect(config).not.toBeNull();
      expect(config!.passTypeId).toBe("pass.com.env.tickets");
      expect(config!.teamId).toBe("ENVTEAM001");
      assertStringIncludes(config!.signingCert, "BEGIN CERTIFICATE");
      assertStringIncludes(config!.signingKey, "BEGIN RSA PRIVATE KEY");
      assertStringIncludes(config!.wwdrCert, "BEGIN CERTIFICATE");
    });
  },
);

describeWithEnv(
  "Apple Wallet env var fallback",
  {
    db: true,
    env: {
      APPLE_WALLET_PASS_TYPE_ID: undefined,
      APPLE_WALLET_SIGNING_CERT: undefined,
      APPLE_WALLET_SIGNING_KEY: undefined,
      APPLE_WALLET_TEAM_ID: undefined,
      APPLE_WALLET_WWDR_CERT: undefined,
    },
  },
  () => {
    it("hasAppleWalletConfig returns true with env vars when DB not configured", () => {
      using _env = setWalletEnvVars();
      expect(settings.appleWallet.hasDbConfig).toBe(false);
      expect(settings.appleWallet.hasConfig).toBe(true);
    });

    it("getAppleWalletConfig falls back to env vars when DB not configured", () => {
      using _env = setWalletEnvVars();
      const config = settings.appleWallet.config;
      expect(config).not.toBeNull();
      expect(config!.passTypeId).toBe("pass.com.env.tickets");
      expect(config!.teamId).toBe("ENVTEAM001");
    });

    it("getAppleWalletConfig prefers DB config over env vars", async () => {
      using _env = setWalletEnvVars();
      await configureAppleWallet();
      const config = settings.appleWallet.config;
      expect(config).not.toBeNull();
      expect(config!.passTypeId).toBe("pass.com.test.tickets");
      expect(config!.teamId).toBe("TESTTEAM01");
    });

    it("settings page shows host Apple Wallet label when env vars configured", async () => {
      using _env = setWalletEnvVars();
      const response = await adminGet("/admin/settings?theme=messages");
      const body = await response.text();
      assertStringIncludes(body, "Host env (pass.com.env.tickets)");
      assertStringIncludes(body, "Currently using");
    });

    it("settings page shows overriding label when both DB and env configured", async () => {
      using _env = setWalletEnvVars();
      await configureAppleWallet();
      const response = await adminGet("/admin/settings?theme=messages");
      const body = await response.text();
      assertStringIncludes(body, "Host env (pass.com.env.tickets)");
      assertStringIncludes(body, "Overriding");
    });
  },
);
