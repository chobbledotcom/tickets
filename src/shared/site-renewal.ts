/**
 * Renewal provisioning for built sites: deadlines, tokens, and the
 * provider pushes that carry them.
 */

import {
  requireBuiltSiteByIdPrimary,
  updateBuiltSite,
  updateBuiltSiteIfUnchanged,
  updateBuiltSiteRenewalState,
} from "#features/built-sites/db.ts";
import type { BuiltSite } from "#features/built-sites/types.ts";
import { compact, range } from "#fp";
import { addMonthsIso } from "#shared/dates.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { nowIso, nowMs } from "#shared/now.ts";
import { sendNtfyError } from "#shared/ntfy.ts";
import { generateRenewalToken } from "#shared/renewal-token.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Outcome } from "#shared/result.ts";
import { serialQueue } from "#shared/serial-queue.ts";
import { resolveHostingProvider } from "#shared/site-hosting.ts";
import { parseDateMs } from "#shared/time-constants.ts";
import { tokenUrl } from "#shared/token-url.ts";

/** Parse a stored read-only deadline as milliseconds, or null if invalid. */
export const parseReadOnlyFromMs = (
  site: Pick<BuiltSite, "readOnlyFrom">,
): number | null => (site.readOnlyFrom ? parseDateMs(site.readOnlyFrom) : null);

/** Stack-forward base: max(now, existing deadline). Falls back to now when missing. */
export const renewalDeadlineBaseMs = (
  site: Pick<BuiltSite, "readOnlyFrom">,
): number => Math.max(nowMs(), parseReadOnlyFromMs(site) ?? 0);

export const addMonthsToRenewalDeadline = (
  site: Pick<BuiltSite, "readOnlyFrom">,
  months: number,
): string =>
  addMonthsIso(new Date(renewalDeadlineBaseMs(site)).toISOString(), months);

/** Build the renewal URL for a given token. */
export const renewalUrlFor = tokenUrl("/renew/?t=");

const logRenewalCdnError = (errorContext: string, error: string): void => {
  logError({
    code: ErrorCode.CDN_REQUEST,
    detail: `${errorContext}: ${error}`,
  });
  sendNtfyError("CDN_REQUEST");
};

type RenewalSecrets = { readOnlyFrom?: string; renewalUrl?: string };

/** Push a subset of site secrets to the hosting provider. Pure I/O — no DB writes. */
const pushSiteSecrets = async (
  site: BuiltSite,
  secrets: RenewalSecrets,
): Promise<Outcome> => {
  if (!site.hostingId) return { error: "No hostingId", ok: false };
  const pairs = compact<[string, string]>([
    secrets.renewalUrl !== undefined
      ? ["RENEWAL_URL", secrets.renewalUrl]
      : null,
    secrets.readOnlyFrom !== undefined
      ? ["READ_ONLY_FROM", secrets.readOnlyFrom]
      : null,
  ]);
  return resolveHostingProvider(site.hostingProvider).setSecrets(
    site.hostingId,
    pairs,
  );
};

/**
 * Push READ_ONLY_FROM (and optionally re-push RENEWAL_URL) to the edge script
 * and persist the cutoff on success. Single DB write per call.
 */
export const syncReadOnlyFrom = async (
  site: BuiltSite,
  cutoffIso: string,
  renewalUrl?: string,
): Promise<Outcome> => {
  const pushResult = await pushSiteSecrets(site, {
    readOnlyFrom: cutoffIso,
    ...(renewalUrl !== undefined ? { renewalUrl } : {}),
  });
  if (pushResult.ok) {
    await updateBuiltSiteRenewalState(site.id, { readOnlyFrom: cutoffIso });
  }
  return pushResult;
};

/** Push the given secrets. A failed push is logged. Returns whether the push
 * landed. */
const pushOrLogFailure = async (
  site: BuiltSite,
  secrets: RenewalSecrets,
  errorContext: string,
): Promise<boolean> => {
  const pushResult = await pushSiteSecrets(site, secrets);
  if (!pushResult.ok) logRenewalCdnError(errorContext, pushResult.error);
  return pushResult.ok;
};

/** Reserve a token for this site's renewals if it holds none yet. The index
 * signals presence because token and index are written together, and only the
 * index resolves a renewal link. A row without an index receives a fresh pair
 * only while still empty, so a losing concurrent attempt keeps the winner's
 * pair. */
const reserveRenewalToken = async (site: BuiltSite): Promise<void> => {
  if (site.renewalTokenIndex) return;
  const candidate = await generateRenewalToken();
  await updateBuiltSite(site.id, (existing) =>
    existing.renewalTokenIndex
      ? null
      : { renewalToken: candidate.token, renewalTokenIndex: candidate.index },
  );
};

/**
 * Provision a site for renewals, and return whether the push landed. The
 * token is reserved first by a revision-fenced write, so of two concurrent
 * attempts one owns the token and the other pushes the same value. The
 * confirm stores the cutoff only while the row keeps the revision it was
 * read at. A rotation mid-provision fails the confirm, and the loop pushes
 * the rotated token, so the provider and the database hold one token. After
 * a failed push the reservation stands with no cutoff, so a retry re-pushes
 * the reserved token.
 */
export const provisionSiteRenewal = async (
  site: BuiltSite,
  months: number,
  errorContext: string,
): Promise<boolean> => {
  await reserveRenewalToken(site);
  const cutoff = addMonthsIso(nowIso(), months);
  for (const _attempt of range(0, 2)) {
    const current = await requireBuiltSiteByIdPrimary(site.id);
    // The reservation just wrote the pair, so the token exists.
    const pushed = await pushOrLogFailure(
      current,
      {
        readOnlyFrom: cutoff,
        renewalUrl: renewalUrlFor(
          requireValue(
            current.renewalToken,
            "Reserved site renewal token missing",
          ),
        ),
      },
      errorContext,
    );
    if (!pushed) return false;
    const confirmed = await updateBuiltSiteIfUnchanged(
      site.id,
      current.siteDataRevision,
      { readOnlyFrom: cutoff },
    );
    if (confirmed) return true;
    // A rotation won the row mid-provision. Loop again and push its token.
  }
  // Rotations kept landing. The cutoff stays unset and a retry resumes.
  logRenewalCdnError(errorContext, "the token kept rotating during provision");
  return false;
};

const serializeRotation = serialQueue();

/**
 * Rotate a site's renewal token. Pushes the new RENEWAL_URL only — the
 * READ_ONLY_FROM cutoff is independent of token identity and is not
 * re-pushed here. Persists the new token on push success, and returns
 * whether the push landed. Rotations queue here so each generates, pushes, and
 * persists its token before the next begins. Concurrent rotations cannot finish
 * out of order and split provider and database tokens. (Cross-isolate callers
 * keep the whole-row revision fence, which retries over a concurrent write
 * rather than clobbering its blob.)
 */
export const rotateRenewalToken = (
  site: BuiltSite,
  errorContext: string,
): Promise<boolean> =>
  serializeRotation(async () => {
    const tokenData = await generateRenewalToken();
    const pushed = await pushOrLogFailure(
      site,
      { renewalUrl: renewalUrlFor(tokenData.token) },
      errorContext,
    );
    if (!pushed) return false;
    await updateBuiltSiteRenewalState(site.id, {
      renewalToken: tokenData.token,
      renewalTokenIndex: tokenData.index,
    });
    return true;
  });

export const completeUnfinishedRenewal = async (
  site: BuiltSite,
  months: number,
): Promise<void> => {
  // An empty read-only cutoff marks an unconfirmed push. Recovery re-pushes
  // the reserved token using the buyer's current plan term.
  if (!site.readOnlyFrom) {
    await provisionSiteRenewal(
      site,
      months,
      `Failed to push renewal secrets for site ${site.id}`,
    );
  }
};
