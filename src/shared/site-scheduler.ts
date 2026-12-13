import { ensureBuiltSiteSchedulerKey } from "#db/built-site-scheduler.ts";
import { findBuiltSiteByIdPrimary } from "#db/built-sites.ts";
import { fetchText } from "#shared/fetch.ts";
import {
  type ParamFault,
  paramFault,
  type Refusal,
} from "#shared/param-faults.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { SCHEDULED_TASK_KEY_ENV } from "#shared/scheduled-keys.ts";
import { siteBaseUrl } from "#shared/site-address.ts";
import {
  resolveHostingProvider,
  siteHostingAccess,
} from "#shared/site-hosting.ts";

/** The kinds of fault in one scheduled task key. The built-sites page writes
 *  its own sentence for each kind. */
export type SchedulerFaultCode =
  | "already_set"
  | "not_accepted"
  | "not_verified";

/** One refused scheduled task key. */
export type SchedulerFault = ParamFault<SchedulerFaultCode>;

type SiteSchedulerResult = Result<void, Refusal<SchedulerFaultCode>>;

/** The catalog sentence of each refused scheduled task key. */
export const SCHEDULER_FAULT_KEYS: Readonly<
  Record<SchedulerFaultCode, string>
> = {
  already_set: "built_sites.scheduler_already_set",
  not_accepted: "built_sites.scheduler_not_accepted",
  not_verified: "built_sites.scheduler_not_verified",
};

const schedulerFault = (
  code: SchedulerFaultCode,
  apiRule: string,
): SchedulerFault => paramFault(code, "", apiRule);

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
      : errorResult(
          schedulerFault(
            "not_accepted",
            "The child did not accept the scheduled task key.",
          ),
        );
  } catch {
    return errorResult(
      schedulerFault(
        "not_verified",
        "The child could not verify the scheduled task key.",
      ),
    );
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
      return errorResult(
        schedulerFault(
          "already_set",
          "The child already has a scheduled task key that this site cannot read.",
        ),
      );
    }
  }
  const key = await ensureBuiltSiteSchedulerKey(siteId);
  const set = await provider.setSecrets(access.hostingId, [
    [SCHEDULED_TASK_KEY_ENV, key],
  ]);
  if (!set.ok) return set;
  return verifyScheduledKey(site.siteUrl, key);
};
