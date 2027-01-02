// effects: pure
/**
 * Keep the verified identity for the current request.
 */

import type { AuthKind, AuthSession } from "#features/auth/index.ts";
import {
  currentRequestStore,
  writeRequestField,
} from "#shared/request/context.ts";

/** The slot stays empty until the first credential check. */
export type SessionState = { kind: AuthKind; value: AuthSession | null };

/** Private-key readers accept either kind. Authentication gates name one. */
export const getCachedSession = (
  kind?: AuthKind,
): AuthSession | null | undefined => {
  const state = currentRequestStore()?.session;
  return kind === undefined || state?.kind === kind ? state?.value : undefined;
};

/** Store the resolved session in the current request's store */
export const setCachedSession = (
  session: AuthSession | null,
  kind: AuthKind = "cookie",
): void => writeRequestField("session", { kind, value: session });

/** Return the verified session for the current request, or throw outside one. */
export const requireRequestSession = (): AuthSession => {
  const session = getCachedSession();
  if (!session) throw new Error("Request session is not active");
  return session;
};
