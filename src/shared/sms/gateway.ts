/**
 * SMS Gate cloud client.
 *
 * Talks to the SMS Gateway for Android™ 3rd-party API (default: the free public
 * cloud at api.sms-gate.app). Message text and recipient numbers are E2E
 * encrypted with the gateway passphrase BEFORE they leave this process, so the
 * relay only ever sees ciphertext (`isEncrypted: true`).
 *
 * Credentials and the passphrase live in encrypted settings. Plaintext PII is
 * supplied transiently by the caller (decrypted under the owner's key) and is
 * never persisted in cleartext.
 */

import * as v from "valibot";
import { settingsRead } from "#db/settings/read.ts";
import { type BodyFault, defineApiClient } from "#shared/api-client.ts";
import { type FetchResult, fetchText } from "#shared/fetch.ts";
import { type Result, requireSuccess } from "#shared/result.ts";
import { fetchTextFollowingSafeRedirects } from "#shared/safe-fetch.ts";
import { DEFAULT_PBKDF2_ITERATIONS, encryptField } from "#shared/sms/e2e.ts";
import {
  isSafeServerFetchUrl,
  validateSafeServerFetchUrl,
} from "#shared/url-safety.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";

/** Default base URL of the free public cloud relay. */
export const DEFAULT_SMS_BASE_URL = "https://api.sms-gate.app";

/** Path of the send-message endpoint (relative to the base URL). */
const MESSAGES_PATH = "/3rdparty/v1/messages";

/** Remove trailing slashes so path concatenation stays stable. */
/* jscpd:ignore-start -- one-line regex replace coincidence */
const normalizeBaseUrl = (baseUrl: string): string =>
  baseUrl.replace(/\/+$/, "");
/* jscpd:ignore-end */

export type SmsGatewayConfig = {
  baseUrl: string;
  username: string;
  password: string;
  passphrase: string;
};

/** The encrypted JSON body sent to the gateway (E2E ciphertext fields). */
export type EncryptedMessagePayload = {
  textMessage: { text: string };
  phoneNumbers: string[];
  isEncrypted: true;
  withDeliveryReport: true;
};

/**
 * Read gateway config from settings. Returns null unless the passphrase and
 * both Basic-auth credentials are present (the base URL falls back to the
 * public cloud).
 */
export const getSmsGatewayConfig = (): SmsGatewayConfig | null => {
  const passphrase = settingsRead.smsGatewayPassphrase;
  const username = settingsRead.smsGatewayUsername;
  const password = settingsRead.smsGatewayPassword;
  if (!passphrase || !username || !password) return null;
  const baseUrl = normalizeBaseUrl(
    settingsRead.smsGatewayBaseUrl || DEFAULT_SMS_BASE_URL,
  );
  if (!isSafeServerFetchUrl(baseUrl)) return null;
  return {
    baseUrl,
    passphrase,
    password,
    username,
  };
};

/**
 * Build the encrypted send payload: the message body and the recipient number
 * are each E2E-encrypted with the passphrase.
 */
export const buildMessagePayload = async (
  phone: string,
  body: string,
  passphrase: string,
  iterations: number = DEFAULT_PBKDF2_ITERATIONS,
): Promise<EncryptedMessagePayload> => {
  const [text, encryptedPhone] = await Promise.all([
    encryptField(body, passphrase, iterations),
    encryptField(phone, passphrase, iterations),
  ]);
  return {
    isEncrypted: true,
    phoneNumbers: [encryptedPhone],
    textMessage: { text },
    withDeliveryReport: true,
  };
};

const basicAuthHeader = (username: string, password: string): string =>
  `Basic ${btoa(`${username}:${password}`)}`;

/** The gateway's answer to a send: the cloud message id. */
const SentMessageSchema = v.object({ id: NonEmptyTextSchema });

/** The error each unreadable answer throws. */
const UNREADABLE_ANSWER: Record<BodyFault, string> = {
  schema: "SMS gateway response missing message id",
  torn: "SMS gateway returned a non-JSON response",
};

/** The error a refused send throws: the status and the start of the body. */
const refusedSendError = (response: FetchResult): string =>
  `SMS gateway returned ${response.status}: ${response.text.slice(0, 200)}`;

/** Answer the cloud message id, or throw the gateway's failure. */
const parseMessageId = (sent: Result<{ id: string }>): string =>
  requireSuccess(sent).id;

/**
 * POST an already-encrypted payload to the gateway. Returns the cloud message
 * id (stored on the outbox row for later status reconciliation).
 */
export const sendEncryptedMessage = async (
  config: SmsGatewayConfig,
  payload: EncryptedMessagePayload,
  fetchImpl: typeof fetchText = fetchText,
): Promise<{ providerId: string }> => {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const baseUrlError = validateSafeServerFetchUrl(
    baseUrl,
    "SMS gateway base URL must be a public https:// domain",
  );
  if (baseUrlError) {
    throw new Error(baseUrlError);
  }
  const client = defineApiClient({
    baseUrl,
    fetchImpl: (url, buildInit) =>
      fetchTextFollowingSafeRedirects(url, buildInit(), fetchImpl),
    headers: () => ({
      authorization: basicAuthHeader(config.username, config.password),
      "content-type": "application/json",
    }),
    parseError: refusedSendError,
    unreadableError: (_label, fault) => UNREADABLE_ANSWER[fault],
  });
  const sent = await client.request(
    MESSAGES_PATH,
    { body: JSON.stringify(payload), method: "POST" },
    SentMessageSchema,
    "Send SMS",
  );
  return { providerId: parseMessageId(sent) };
};
