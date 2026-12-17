/**
 * Carries submitted form values across a POST → redirect → GET cycle without
 * putting them in a cookie or the URL. The stash token travels inside the
 * existing HttpOnly, SameSite=Strict flash cookie.
 *
 * A warm-isolate optimisation with a graceful cold fallback. A cold or
 * different isolate misses, and the flash cookie still carries the
 * message, so the stash is NEVER a correctness dependency.
 *
 * Entries are one-shot, expire in seconds, and are capped in per-entry size and
 * total count to bound memory and limit abuse.
 */

import { generateSecureToken } from "#crypto/utils.ts";
import { partition } from "#fp";
import { registerCache } from "#shared/cache-registry.ts";
import {
  FORM_STASH_MAX_BYTES,
  FORM_STASH_MAX_ENTRIES,
  FORM_STASH_TTL_MS,
} from "#shared/limits.ts";
import { nowMs } from "#shared/now.ts";

type StashEntry = { data: string; expires: number };

/** Token → serialized form body. Module-global so it survives across requests
 * on a warm isolate. It is discarded when the isolate recycles, which the
 * cookie-flash fallback covers. */
const store = new Map<string, StashEntry>();

registerCache(() => ({
  capacity: FORM_STASH_MAX_ENTRIES,
  entries: store.size,
  name: "form-stash",
}));

/**
 * Drop expired entries, then evict oldest-inserted survivors until there is
 * room for one more. A Map preserves insertion order, so iterating yields the
 * oldest first.
 */
const evict = (): void => {
  const now = nowMs();
  const [expired, survivors] = partition(
    ([, entry]: [string, StashEntry]) => entry.expires <= now,
  )([...store]);
  for (const [token] of expired) {
    // single-assignment-ignore: Removes expired entry from warm-isolate stash.
    store.delete(token);
  }
  const excess = Math.max(0, survivors.length - (FORM_STASH_MAX_ENTRIES - 1));
  for (const [token] of survivors.slice(0, excess)) {
    // single-assignment-ignore: Evicts oldest entry at stash cap.
    store.delete(token);
  }
};

/**
 * Stash a serialized form body and return its redemption token. Returns null
 * when the body is empty or larger than FORM_STASH_MAX_BYTES, so the caller
 * falls back to the cookie flash. The serialized body is percent-encoded
 * ASCII, so character length equals byte length.
 */
export const stashForm = (data: string): string | null => {
  if (!data || data.length > FORM_STASH_MAX_BYTES) return null;
  evict();
  const token = generateSecureToken();
  // single-assignment-ignore: Stores serialized form in warm-isolate stash.
  store.set(token, { data, expires: nowMs() + FORM_STASH_TTL_MS });
  return token;
};

export const takeForm = (token: string): string | null => {
  const entry = store.get(token);
  if (!entry) return null;
  // single-assignment-ignore: Removes redeemed entry from warm-isolate stash.
  store.delete(token);
  return entry.expires <= nowMs() ? null : entry.data;
};
