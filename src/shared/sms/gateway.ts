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
import { ResourceIdSchema } from "#payment/resource-id.ts";
import { defineApiClient } from "#shared/api-client.ts";
import { type FetchResult, fetchText } from "#shared/fetch.ts";
import { isAbortOrTimeoutError } from "#shared/named-error.ts";
import { normalizePath } from "#shared/path.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { errorResult, type Result, tryResultAsync } from "#shared/result.ts";
import { DEFAULT_PBKDF2_ITERATIONS, encryptField } from "#shared/sms/e2e.ts";
import {
  isSafeServerFetchUrl,
  validateSafeServerFetchUrl,
} from "#shared/url-safety.ts";

/** Default base URL of the free public cloud relay. */
export const DEFAULT_SMS_BASE_URL = "https://api.sms-gate.app";

/** Path of the send-message endpoint (relative to the base URL). */
const MESSAGES_PATH = "/3rdparty/v1/messages";

export type SmsGatewayConfig = {
  baseUrl: string;
  username: string;
  password: string;
  passphrase: string;
};

/** The encrypted JSON body sent to the gateway (E2E ciphertext fields). */
type EncryptedMessagePayload = {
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
  const baseUrl = normalizePath(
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

const SentMessageSchema = v.object({ id: ResourceIdSchema });
const QueueLimitSchema = v.object({ error: v.literal("QueueLimitExceeded") });
const SMS_TIMEOUT_MS = 20_000;

export type SmsGatewayFailure =
  | "queue-limit"
  | "refused"
  | "timeout"
  | "unknown";

/** Only the queue limit proves that a 503 came before acceptance. */
const gatewayFailure = ({ status, text }: FetchResult): SmsGatewayFailure => {
  if (status === 408 || status === 504) return "timeout";
  if (status === 503 && v.is(QueueLimitSchema, parseJsonOrNull(text))) {
    return "queue-limit";
  }
  return status >= 400 && status < 500 ? "refused" : "unknown";
};

/** Never replay the POST, even if the gateway redirects to its own host. */
export const sendEncryptedMessage = async (
  config: SmsGatewayConfig,
  payload: EncryptedMessagePayload,
  fetchImpl: typeof fetchText = fetchText,
): Promise<Result<{ id: string }, SmsGatewayFailure>> => {
  const baseUrl = normalizePath(config.baseUrl);
  const baseUrlError = validateSafeServerFetchUrl(
    baseUrl,
    "SMS gateway base URL must be a public https:// domain",
  );
  if (baseUrlError) {
    throw new Error(baseUrlError);
  }
  const client = defineApiClient<SmsGatewayFailure>({
    baseUrl,
    fetchImpl: (url, buildInit) => fetchImpl(url, buildInit()),
    headers: () => ({
      authorization: basicAuthHeader(config.username, config.password),
      "content-type": "application/json",
    }),
    parseError: gatewayFailure,
    unreadableError: () => "unknown",
  });
  const attempt = await tryResultAsync(() =>
    client.request(
      MESSAGES_PATH,
      {
        body: JSON.stringify(payload),
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(SMS_TIMEOUT_MS),
      },
      SentMessageSchema,
      "Send SMS",
    ),
  );
  if (attempt.ok) return attempt.value;
  return errorResult(
    isAbortOrTimeoutError(attempt.error) ? "timeout" : "unknown",
  );
};
