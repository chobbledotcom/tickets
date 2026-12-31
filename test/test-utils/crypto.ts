/**
 * Test crypto utilities — wallet certificates and related helpers.
 *
 * The static RSA credentials are test-only and deliberately public. Keeping
 * them fixed makes independent signature checks repeatable and avoids slow key
 * generation in every test isolate.
 */

import { assert } from "@std/assert";
import { spy } from "@std/testing/mock";
import type { SigningCredentials } from "#shared/apple-wallet/index.ts";
import type { GoogleWalletCredentials } from "#shared/wallets/google-wallet.ts";

/** Count only private-key operations, not symmetric decryption. */
export const withRsaDecryptCount = async <T>(run: () => Promise<T>) => {
  using decrypt = spy(crypto.subtle, "decrypt");
  const result = await run();
  const rsaDecryptCount = decrypt.calls.filter(
    ({ args }) => args[1].algorithm.name === "RSA-OAEP",
  ).length;
  return { result, rsaDecryptCount };
};

const fixture = (filename: string): string =>
  Deno.readTextFileSync(
    new URL(`../fixtures/apple-wallet/${filename}`, import.meta.url),
  );

const SIGNING_KEY_PKCS8 = fixture("signing-key-pkcs8.pem");
const MISMATCHED_SIGNING_KEY = fixture("mismatched-key-pkcs8.pem");
const TEST_CERTS: SigningCredentials = {
  passTypeId: "pass.com.test.tickets",
  signingCert: fixture("signing-cert.pem"),
  signingKey: fixture("signing-key-pkcs1.pem"),
  teamId: "TESTTEAM01",
  wwdrCert: fixture("wwdr-cert.pem"),
};

/** Return the fixed test certificates for Apple Wallet signing. */
export const generateTestCerts = (): SigningCredentials => TEST_CERTS;

export const getMismatchedAppleWalletKey = (): string => MISMATCHED_SIGNING_KEY;

/** Configure all Apple Wallet settings in the database using the test certs.
 *  Shared by the apple-wallet settings tests and the wallet webservice tests. */
export const configureAppleWallet = async (): Promise<void> => {
  const { settings } = await import("#db/settings.ts");
  const testCerts = generateTestCerts();
  /* jscpd:ignore-start -- lazy test-helper imports and wallet settings seed */
  await Promise.all([
    settings.update.appleWallet.passTypeId("pass.com.test.tickets"),
    settings.update.appleWallet.teamId("TESTTEAM01"),
    settings.update.appleWallet.signingCert(testCerts.signingCert),
    settings.update.appleWallet.signingKey(testCerts.signingKey),
    settings.update.appleWallet.wwdrCert(testCerts.wwdrCert),
  ]);
};

/** Return fixed Google Wallet credentials using the test RSA key. */
export const generateGoogleTestCreds = (): GoogleWalletCredentials => ({
  issuerId: "1234567890",
  serviceAccountEmail: "test@test-project.iam.gserviceaccount.com",
  serviceAccountKey: SIGNING_KEY_PKCS8,
});

export const getTestDataKey = async (): Promise<CryptoKey> => {
  const { testCookie } = await import("#test-utils/session.ts");
  const { getSessionCookieName } = await import("#shared/cookies.ts");
  const { unwrapKeyWithToken } = await import("#crypto/keys.ts");
  const { getSession } = await import("#db/sessions.ts");
  /* jscpd:ignore-end */
  const cookie = await testCookie();
  const sessionMatch = cookie.match(
    new RegExp(`${getSessionCookieName()}=([^;]+)`),
  );
  const token = sessionMatch![1]!;
  const session = await getSession(token);
  return unwrapKeyWithToken(session!.wrappedDataKey!, token);
};

/* jscpd:ignore-start -- lazy test-helper imports matching role-sessions preamble */
export const getTestPrivateKey = async (): Promise<CryptoKey> => {
  const { decryptWithKey } = await import("#crypto/encryption.ts");
  const { importPrivateKey } = await import("#crypto/hybrid.ts");
  const { settings } = await import("#db/settings.ts");
  const { getOwnerDataKey } = await import("#test-utils/owner-key.ts");

  const dataKey = await getOwnerDataKey();
  /* jscpd:ignore-end */
  const wrappedPrivateKey = settings.wrappedPrivateKey;
  assert(wrappedPrivateKey !== "", "Test setup failed: no wrapped private key");
  const privateKeyJwk = await decryptWithKey(wrappedPrivateKey, dataKey);
  return importPrivateKey(privateKeyJwk);
};
