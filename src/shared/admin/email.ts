// effects: pure
/** Pure environment readers for the configured admin email address. */

import { getEnv } from "#shared/env.ts";
import { parseEmail, type ValidEmail } from "#shared/validation/email.ts";

/** Read and validate ADMIN_EMAIL_ADDRESS. Also returns the trimmed raw value. */
export const readAdminEmailEnv = (): {
  email: ValidEmail | null;
  raw: string | null;
} => {
  const raw = getEnv("ADMIN_EMAIL_ADDRESS")?.trim() || null;
  return { email: raw === null ? null : parseEmail(raw), raw };
};

/** The Support feature is available when ADMIN_EMAIL_ADDRESS is set and valid. */
export const isSupportEnabled = (): boolean =>
  readAdminEmailEnv().email !== null;
