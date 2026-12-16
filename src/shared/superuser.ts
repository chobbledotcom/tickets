import { hashPassword } from "#crypto/hashing.ts";
import { wrapDataKeyForPassword } from "#crypto/keys.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  createUser,
  getUserByUsername,
  onUsersInvalidated,
} from "#db/users.ts";
import { iterateUntil, lazyRef, ttlCache } from "#fp";
import { readAdminEmailEnv } from "#shared/admin-email.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import type { EmailConfig } from "#shared/email.ts";
import { sendEmailOk } from "#shared/email-ok.ts";
import { MAX_ADMIN_EMAIL_LOCAL_PART } from "#shared/limits.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { nowMs } from "#shared/now.ts";
import { emailLocalPart, type ValidEmail } from "#shared/validation/email.ts";
import { escapeHtmlApostrophes } from "#shared/xml.ts";
import { validateUsername } from "#templates/fields/validators.ts";
import type { SuperuserChoice } from "#types";

export type SuperuserState =
  | {
      available: false;
    }
  | {
      available: true;
      email: ValidEmail;
      username: string;
      choice: SuperuserChoice;
      userExists: boolean;
      activated: boolean;
    };

export const getAdminEmailAddress = (): ValidEmail | null => {
  const { email, raw } = readAdminEmailEnv();
  if (raw === null) return null;
  if (!email) {
    logError({
      code: ErrorCode.DATA_INVALID,
      detail: `ADMIN_EMAIL_ADDRESS is not a valid email: ${raw}`,
    });
    return null;
  }
  return email;
};

export const getSuperuserUsername = (email: ValidEmail): string | null => {
  const username = emailLocalPart(email).toLowerCase();
  // SMTP refuses a local part past MAX_ADMIN_EMAIL_LOCAL_PART, so a longer
  // address parses as an email but cannot receive the recovery email.
  const error =
    username.length > MAX_ADMIN_EMAIL_LOCAL_PART
      ? `must be at most ${MAX_ADMIN_EMAIL_LOCAL_PART} characters (the SMTP limit for an email local part)`
      : validateUsername(username);
  if (error) {
    logError({
      code: ErrorCode.DATA_INVALID,
      detail: `Derived superuser username "${username}" is invalid: ${error}`,
    });
    return null;
  }
  return username;
};

type SuperuserAccount = { userExists: boolean; activated: boolean };

/**
 * Cache of the superuser account-state lookup — the only DB-touching part of the
 * owner settings nag, recomputed on every owner page view. Keyed by the derived
 * username so a username change (tests only) gets its own entry. Cleared on any
 * user write: createUser / activateUser / deleteUser all funnel through
 * invalidateUsersCache, which fires the registered listener below. The TTL
 * matches the users cache so cross-isolate staleness is bounded identically.
 */
const SUPERUSER_ACCOUNT_TTL_MS = 15_000;
const superuserAccountCache = ttlCache<string, SuperuserAccount>(
  SUPERUSER_ACCOUNT_TTL_MS,
  nowMs,
);
// Bumped on every users-cache invalidation. A lookup that began before an
// invalidation captured the old generation, so it must not write stale data
// back. This mirrors the keyed cache's own generation guard.
const [getCacheGeneration, setCacheGeneration] = lazyRef<number>(() => 0);
onUsersInvalidated(() => {
  // single-assignment-ignore: Clears TTL cache on users invalidation.
  superuserAccountCache.clear();
  setCacheGeneration(getCacheGeneration() + 1);
});

/** Resolve the superuser account state, serving from cache when warm. */
const getSuperuserAccount = async (
  username: string,
): Promise<SuperuserAccount> => {
  const cached = superuserAccountCache.get(username);
  if (cached) return cached;
  // Snapshot the generation before the await. If a user write invalidates the
  // cache while getUserByUsername runs, this result predates the write. Return
  // it to this caller without caching it.
  const generation = getCacheGeneration();
  const user = await getUserByUsername(username);
  const account: SuperuserAccount = {
    activated: user !== null && user.wrappedDataKey !== null,
    userExists: user !== null,
  };
  if (generation === getCacheGeneration()) {
    // single-assignment-ignore: Stores superuser state in TTL cache.
    superuserAccountCache.set(username, account);
  }
  return account;
};

export const getSuperuserState = async (): Promise<SuperuserState> => {
  const email = getAdminEmailAddress();
  if (!email) {
    return { available: false };
  }

  const username = getSuperuserUsername(email);
  if (!username) return { available: false };

  const { userExists, activated } = await getSuperuserAccount(username);

  const choice = settingsRead.superuserChoice;

  return {
    activated,
    available: true,
    choice,
    email,
    userExists,
    username,
  };
};

const PASSWORD_ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** Each draw asks for twice the characters still needed, so one draw is almost
 * always enough, and even a dozen is a freak run. A run that reaches this many
 * draws has a randomness source that hands back nothing usable. */
const MAX_PASSWORD_DRAWS = 100;

export const generateSuperuserPassword = (length = 12): string => {
  const alphabetLength = PASSWORD_ALPHABET.length;
  const maxValidByte = 256 - (256 % alphabetLength);
  return iterateUntil({ draw: 0, result: "" }, ({ draw, result }) => {
    if (draw >= MAX_PASSWORD_DRAWS) {
      throw new Error("Could not draw enough random characters for a password");
    }
    // Rejection sampling: bytes past the last whole multiple of the alphabet
    // are dropped so every character stays equally likely.
    const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
    const valid = Array.from(bytes).filter((byte) => byte < maxValidByte);
    const picked = valid
      .slice(0, length - result.length)
      .map((byte) => PASSWORD_ALPHABET[byte % alphabetLength])
      .join("");
    const nextResult = result + picked;
    return nextResult.length >= length
      ? { done: true, value: nextResult }
      : { done: false, next: { draw: draw + 1, result: nextResult } };
  });
};

export const createActivatedSuperuser = async (opts: {
  username: string;
  password: string;
  dataKey: CryptoKey;
}): Promise<ReturnType<typeof createUser>> => {
  const passwordHash = await hashPassword(opts.password);
  // v2: bind the superuser's wrapped DATA_KEY to its generated password
  // (emailed out-of-band, never stored). This creates the sanctioned recovery
  // account.
  const wrappedDataKey = await wrapDataKeyForPassword(
    opts.dataKey,
    opts.password,
    passwordHash,
  );
  return createUser(opts.username, passwordHash, wrappedDataKey, "owner");
};

/** Escape HTML special characters for safe email HTML bodies */
const escapeHtmlEmail = escapeHtmlApostrophes("&#39;");

/** Send the superuser credentials email. Returns true on 2xx status. */
export const sendSuperuserCredentialsEmail = async (
  config: EmailConfig,
  opts: {
    email: ValidEmail;
    username: string;
    password: string;
  },
): Promise<boolean> => {
  const domain = getEffectiveDomain();
  return sendEmailOk(config, {
    html: `<p>A superuser account has been enabled for this ticket platform.</p>
<p>Login URL: https://${escapeHtmlEmail(domain)}/admin/</p>
<p>Username: <strong>${escapeHtmlEmail(opts.username)}</strong></p>
<p>Password: <strong>${escapeHtmlEmail(opts.password)}</strong></p>
<p>Store this password securely. This account can decrypt attendee data and invite replacement owner accounts.</p>`,
    subject: "Superuser account enabled",
    text:
      "A superuser account has been enabled for this ticket platform.\n\n" +
      `Login URL: https://${domain}/admin/\n` +
      `Username: ${opts.username}\n` +
      `Password: ${opts.password}\n\n` +
      "Store this password securely. This account can decrypt attendee data and invite replacement owner accounts.",
    to: opts.email,
  });
};
