// effects: pure
import { hmacHash } from "#crypto/hashing.ts";
import { base64ToBase64Url, constantTimeEqual } from "#crypto/utils.ts";
import { requireValue } from "#shared/required-value.ts";
import { isPositiveSafeInteger } from "#shared/validation/number.ts";

const PREFIX = "refund-cases:1:";

/** Make the owner queue's keyset boundary opaque and tamper-evident. */
export const writeProviderRefundCursor = async (
  id: number,
): Promise<string> => {
  if (!isPositiveSafeInteger(id)) {
    throw new Error("Refund-case cursor id must be a positive safe integer");
  }
  const value = String(id);
  return `${value}.${base64ToBase64Url(await hmacHash(PREFIX + value))}`;
};

/** Read one canonical cursor, or null when user input was changed/malformed. */
export const readProviderRefundCursor = async (
  cursor: string,
): Promise<number | null> => {
  const match = /^(\d+)\.([A-Za-z0-9_-]+)$/u.exec(cursor);
  if (match === null) return null;
  const rawId = requireValue(match[1], "Refund cursor id missing");
  const signature = requireValue(match[2], "Refund cursor signature missing");
  const id = Number(rawId);
  if (!isPositiveSafeInteger(id) || String(id) !== rawId) return null;
  const expected = base64ToBase64Url(await hmacHash(PREFIX + rawId));
  return constantTimeEqual(expected, signature) ? id : null;
};
