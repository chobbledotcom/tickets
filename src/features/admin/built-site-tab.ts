/** Where a built-site tab lives, and the one way a tab write answers back. A
 * write that worked answers its success line and leaves an activity line. A
 * write that failed answers its failure line, on that tab. */

import { logActivity } from "#db/activity-log.ts";
import { identity } from "#fp";
import { errorRedirect, redirect } from "#routes/response.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { tabPath } from "#shared/entity-pages/core.ts";
import type { SiteFailure } from "#shared/site-hosting.ts";

type SiteOutcome = { ok: true } | SiteFailure;

/** One tab of a built site's page, by its URL segment. */
type BuiltSiteTab = "maintenance" | "renewal" | "secrets" | "support-message";

/** Where one built-site tab lives: the record's declared route and the tab. */
const builtSiteTabPath = (id: number, tab: BuiltSiteTab): string =>
  tabPath(adminPath("builtSite", { id }), tab);

/** Answer a tab write with the line its outcome earns, back on that tab. */
export const answerTab = (
  tab: BuiltSiteTab,
  id: number,
  outcome: SiteOutcome,
  success: string,
  failure: (error: string) => string = identity,
  successStatus: 302 | 303 = 303,
): Response =>
  outcome.ok
    ? redirect(builtSiteTabPath(id, tab), success, true, {
        status: successStatus,
      })
    : refuseTab(tab, id, failure(outcome.error), outcome.status ?? 502);

/** Refuse a tab write whose message the handler already knows, back on that
 * tab. The other half of {@link answerTab}: a write that runs first answers
 * through its outcome, and a write that stops before it answers here. */
export const refuseTab = (
  tab: BuiltSiteTab,
  id: number,
  message: string,
  status = 409,
): Response =>
  errorRedirect(builtSiteTabPath(id, tab), message, undefined, status);

/** What a tab write leaves when it worked, and what its tab shows either way. */
export type LoggedTabLines = {
  activity: string;
  success: string;
  successStatus?: 302;
};

/** Log a tab write's activity line when it worked, then answer its tab. The
 * one place a tab write sends its work to the activity log. */
export const answerLoggedTab = async (
  tab: BuiltSiteTab,
  id: number,
  outcome: SiteOutcome,
  { activity, success, successStatus }: LoggedTabLines,
): Promise<Response> => {
  if (outcome.ok) await logActivity(activity);
  return answerTab(tab, id, outcome, success, identity, successStatus);
};
