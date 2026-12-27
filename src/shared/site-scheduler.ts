import { findBuiltSiteByIdPrimary } from "#features/built-sites/db.ts";
import { ensureBuiltSiteSchedulerKey } from "#features/built-sites/scheduler-db.ts";
import { fetchText } from "#shared/fetch.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { SCHEDULED_TASK_KEY_ENV } from "#shared/scheduled-keys.ts";
import { siteBaseUrl } from "#shared/site-address.ts";
import {
  resolveHostingProvider,
  siteHostingAccess,
} from "#shared/site-hosting.ts";

export type SchedulerFault = {
  code: "already_set" | "not_accepted" | "not_verified";
};

type SiteSchedulerResult = Result<void, string | SchedulerFault>;

const getSite = async (siteId: number) => {
  const site = await findBuiltSiteByIdPrimary(siteId);
  if (!site) throw new Error(`Built site not found: ${siteId}`);
  return site;
};

const verifyScheduledKey = async (
  siteUrl: string,
  key: string,
): Promise<SiteSchedulerResult> => {
  try {
    const result = await fetchText(`${siteBaseUrl(siteUrl)}/scheduled`, {
      headers: { authorization: `Bearer ${key}` },
      method: "POST",
      redirect: "manual",
    });
    return result.status === 204 && result.text === ""
      ? okResult(undefined)
      : errorResult<SchedulerFault>({ code: "not_accepted" });
  } catch {
    return errorResult<SchedulerFault>({ code: "not_verified" });
  }
};

export const provisionSiteScheduler = async (
  siteId: number,
): Promise<SiteSchedulerResult> => {
  const site = await getSite(siteId);
  const access = siteHostingAccess(
    site,
    "its scheduled task key cannot be set",
  );
  if (!access.ok) return access;
  const provider = resolveHostingProvider(site.hostingProvider);
  if (!site.scheduledTaskKey) {
    const listed = await provider.getSecretNames(access.hostingId);
    if (!listed.ok) return listed;
    if (listed.value.includes(SCHEDULED_TASK_KEY_ENV)) {
      return errorResult<SchedulerFault>({ code: "already_set" });
    }
  }
  const key = await ensureBuiltSiteSchedulerKey(siteId);
  const set = await provider.setSecrets(access.hostingId, [
    [SCHEDULED_TASK_KEY_ENV, key],
  ]);
  if (!set.ok) return set;
  return verifyScheduledKey(site.siteUrl, key);
};
