import { updateBuiltSite } from "#db/built-sites.ts";
import { requireValue } from "#shared/required-value.ts";
import { generateScheduledTaskKey } from "#shared/scheduled-keys.ts";

/** Create one active key for a built site, or return its existing key. */
export const ensureBuiltSiteSchedulerKey = async (
  siteId: number,
): Promise<string> => {
  const candidate = generateScheduledTaskKey();
  const updated = await updateBuiltSite(siteId, (existing) =>
    existing.scheduledTaskKey ? null : { scheduledTaskKey: candidate },
  );
  if (!updated) throw new Error(`Built site not found: ${siteId}`);
  return requireValue(
    updated.scheduledTaskKey,
    `Built site scheduler key missing: ${siteId}`,
  );
};
