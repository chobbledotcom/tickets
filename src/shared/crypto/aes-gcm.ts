// effects: pure
/**
 * AES-256-GCM over raw key bytes.
 *
 * Two implementations do the same job at different payload sizes.
 * Synchronous node:crypto is faster on small values such as names, log lines,
 * and wrapped keys. Web Crypto wins on large blobs and offloads them to a
 * threadpool instead of blocking the event loop. Callers do not choose:
 * {@link aesGcmEncryptBytes} and {@link aesGcmDecryptBytes} pick by payload
 * size. Both write the same bytes, so either side reads the other's output.
 */

import { createCipheriv, createDecipheriv } from "node:crypto";
import { concatBytes, getRandomBytes } from "./utils.ts";

/** Key length AES-256 takes, in bytes. */
export const AES_KEY_BYTES = 32;

/** Length of the authentication tag appended to every ciphertext, in bytes. */
const GCM_TAG_BYTES = 16;

/** Length of the initialisation vector, in bytes. */
const IV_BYTES = 12;

/**
 * Payload size at/below which node:crypto's synchronous AES-GCM beats Web Crypto
 * (whose fixed per-call overhead dominates small inputs) while its event-loop
 * blocking stays negligible. Larger blobs (files/backups) use Web Crypto, which
 * is faster above this size and offloads to a threadpool instead of blocking.
 */
const NODE_AES_MAX_BYTES = 64 * 1024;

/** The IV and ciphertext bytes one AES-GCM encryption produces. */
export type AesGcmEncrypted = { iv: Uint8Array; ciphertext: Uint8Array };

/** Hands back the Web Crypto key the large-payload path needs. Nothing imports
 * a key until a payload is actually big enough to want one. */
export type WebKeySource = () => Promise<CryptoKey>;

/**
 * AES-256-GCM encrypt via node:crypto (synchronous, raw key bytes).
 * Output matches the Web Crypto layout — ciphertext with the tag appended —
 * so values stay interoperable with the Web Crypto paths.
 */
const nodeAesGcmEncrypt = (
  data: Uint8Array,
  keyBytes: Uint8Array,
): AesGcmEncrypted => {
  const iv = getRandomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyBytes, iv);
  const ciphertext = concatBytes([
    cipher.update(data),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return { ciphertext, iv };
};

/** AES-256-GCM decrypt via node:crypto (synchronous, raw key bytes) */
const nodeAesGcmDecrypt = (
  iv: Uint8Array,
  ciphertext: Uint8Array,
  keyBytes: Uint8Array,
): Uint8Array => {
  const tag = ciphertext.subarray(ciphertext.length - GCM_TAG_BYTES);
  const body = ciphertext.subarray(0, ciphertext.length - GCM_TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", keyBytes, iv);
  decipher.setAuthTag(tag);
  return concatBytes([decipher.update(body), decipher.final()]);
};

/** AES-GCM encrypt raw data with an imported key, returning IV and ciphertext */
export const aesGcmEncryptRaw = async (
  data: BufferSource,
  key: CryptoKey,
): Promise<AesGcmEncrypted> => {
  const iv = getRandomBytes(IV_BYTES);
  const ciphertext = await crypto.subtle.encrypt(
    { iv: iv as BufferSource, name: "AES-GCM" },
    key,
    data,
  );
  return { ciphertext: new Uint8Array(ciphertext), iv };
};

/** AES-GCM encrypt a text string with an imported key */
export const aesGcmEncryptText = (
  plaintext: string,
  key: CryptoKey,
): Promise<AesGcmEncrypted> =>
  aesGcmEncryptRaw(new TextEncoder().encode(plaintext), key);

/** AES-GCM decrypt raw data with an imported key */
export const aesGcmDecryptRaw = (
  iv: Uint8Array,
  ciphertext: Uint8Array,
  key: CryptoKey,
): Promise<ArrayBuffer> =>
  crypto.subtle.decrypt(
    { iv: iv as BufferSource, name: "AES-GCM" },
    key,
    ciphertext as BufferSource,
  );

/** Curried by usage, then by key bytes, so each entry point below already has
 * the key source it needs. */
const importsAesKey =
  (usages: KeyUsage[]) =>
  (keyBytes: Uint8Array): WebKeySource =>
  () =>
    crypto.subtle.importKey(
      "raw",
      keyBytes as BufferSource,
      { name: "AES-GCM" },
      false,
      usages,
    );

const importsEncryptKey = importsAesKey(["encrypt"]);
const importsDecryptKey = importsAesKey(["decrypt"]);

/** Import raw AES-256 key bytes for a caller that holds the key itself. The
 *  key seals and opens values. */
export const importAesKeyBytes = (keyBytes: Uint8Array): Promise<CryptoKey> =>
  importsAesKey(["encrypt", "decrypt"])(keyBytes)();

/**
 * AES-GCM encrypt with raw key bytes. Picks the faster implementation for the
 * payload size.
 *
 * `webKey` lets a caller pass a cached Web Crypto key instead of importing a
 * fresh one. It runs only when the payload takes the Web Crypto path.
 */
export const aesGcmEncryptBytes = async (
  data: Uint8Array,
  keyBytes: Uint8Array,
  webKey: WebKeySource = importsEncryptKey(keyBytes),
): Promise<AesGcmEncrypted> =>
  data.length <= NODE_AES_MAX_BYTES
    ? nodeAesGcmEncrypt(data, keyBytes)
    : await aesGcmEncryptRaw(data as BufferSource, await webKey());

/**
 * AES-GCM decrypt with raw key bytes. This mirrors {@link aesGcmEncryptBytes}.
 * It measures ciphertext length, which includes the tag that plaintext lacks.
 *
 * Values shorter than a tag never came from this format, so reject them by
 * name. Reading a tag from a short buffer slices bytes from the wrong end.
 */
export const aesGcmDecryptBytes = async (
  iv: Uint8Array,
  ciphertext: Uint8Array,
  keyBytes: Uint8Array,
  webKey: WebKeySource = importsDecryptKey(keyBytes),
): Promise<Uint8Array> => {
  if (ciphertext.length < GCM_TAG_BYTES) {
    throw new Error(
      `Encrypted value is too short: ${ciphertext.length} bytes cannot hold a ${GCM_TAG_BYTES}-byte authentication tag`,
    );
  }
  return ciphertext.length <= NODE_AES_MAX_BYTES
    ? nodeAesGcmDecrypt(iv, ciphertext, keyBytes)
    : new Uint8Array(await aesGcmDecryptRaw(iv, ciphertext, await webKey()));
};
