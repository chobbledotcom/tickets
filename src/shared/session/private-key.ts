/**
 * Deriving the private key needs the authenticated session: its token unwraps
 * the DATA_KEY, which decrypts the stored private key.
 *
 * The session store is bound to the current request's async context, so the
 * accessor can only ever return *this* request's own session. The derivation is
 * keyed by that session's unique token, so no path lets one request obtain
 * another's key.
 *
 * Outside a request there is no session, and the accessor FAILS CLOSED.
 */

import { getPrivateKeyFromSession } from "#crypto/hybrid.ts";
import type { WrappedKey } from "#crypto/sealed.ts";
import { settingsRead } from "#db/settings/read.ts";
import { namedError } from "#shared/named-error.ts";
import {
  currentRequestStore,
  writeRequestField,
} from "#shared/request/context.ts";

/** Minimal session shape needed to derive the private key. */
type KeyedSession = { token: string; wrappedDataKey: WrappedKey | null };

/** Per-request memoised private key derivation keyed to the session token. */
export type RequestPrivateKeyState = {
  readonly promise: Promise<CryptoKey | null>;
  readonly token: string;
};

/** Thrown when the current session's private key cannot be derived (for
 * example missing wrappedDataKey, no key pair configured, or unwrap failure). */
export class SessionKeyError extends namedError("SessionKeyError") {
  constructor() {
    super("Private key unavailable for session");
  }
}

/**
 * Derive the private key for a session, or return null on failure.
 * Failure occurs when there is no wrapped data key, no stored private key, or
 * an unwrap error (for example after a DB_ENCRYPTION_KEY rotation).
 */
const getSessionPrivateKey = async (
  session: KeyedSession,
): Promise<CryptoKey | null> => {
  if (!session.wrappedDataKey) return null;
  if (!settingsRead.wrappedPrivateKey) return null;

  try {
    return await getPrivateKeyFromSession(
      session.token,
      session.wrappedDataKey,
      settingsRead.wrappedPrivateKey,
    );
  } catch {
    return null;
  }
};

/**
 * Private key for the current request's session, or null when there is no
 * session in scope or its key cannot be derived.
 */
export const getRequestPrivateKey = (): Promise<CryptoKey | null> => {
  const store = currentRequestStore();
  if (!store) return Promise.resolve(null);
  const session = store.session?.value;
  if (!session) return Promise.resolve(null);
  const cached = store.privateKey;
  if (cached && cached.token === session.token) return cached.promise;
  const promise = getSessionPrivateKey(session);
  writeRequestField("privateKey", { promise, token: session.token });
  return promise;
};

/**
 * Private key for the current request's session, throwing {@link SessionKeyError}
 * when unavailable. Use this where decryption must succeed for the page to
 * render (the activity log, attendee PII). The central request error handler
 * turns SessionKeyError into a re-authenticate response.
 */
export const requireRequestPrivateKey = async (): Promise<CryptoKey> => {
  const key = await getRequestPrivateKey();
  if (!key) throw new SessionKeyError();
  return key;
};
