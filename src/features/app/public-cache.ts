import { readPublicPageRevisionOrNull } from "#db/public-page-revision.ts";
import {
  canCheckPublicMaintenance,
  claimOrganicMaintenanceWake,
} from "#features/app/rules.ts";
import {
  PRIVATE_NO_STORE,
  PUBLIC_PAGE_HEADERS,
} from "#shared/cache/headers.ts";
import { nowMs } from "#shared/now.ts";
import { beginPublicPageDeadline } from "#shared/public/page-deadline.ts";
import {
  matchingPublicPageTagOrNull,
  publicPageTag,
  publicPageTagContext,
} from "#shared/public/page-etag.ts";
import {
  currentRequestStore,
  getCurrentCsrfToken,
  getLocale,
  openingRevisionOrNull,
  writeRequestField,
} from "#shared/request/context.ts";

export type PipelineResult = {
  maintain: boolean;
  response: Response;
  validator?: { tag: string; deadline: number };
};
const VARY = PUBLIC_PAGE_HEADERS.join(", ");

/** Maintenance and pending work can use up the page's remaining lifetime. */
export const finishResponse = ({
  response,
  validator,
}: PipelineResult): Response => {
  if (!validator) {
    if (!response.headers.has("cache-control")) {
      response.headers.set("cache-control", PRIVATE_NO_STORE);
    }
    return response;
  }
  const { tag, deadline } = validator;
  const seconds = Math.max(
    0,
    Math.min(60, Math.floor((deadline - nowMs()) / 1000)),
  );
  response.headers.set("etag", tag);
  response.headers.set(
    "cache-control",
    `public, max-age=0, s-maxage=${seconds}, must-revalidate`,
  );
  response.headers.append("vary", VARY);
  return response;
};

const notModified = (
  validator: NonNullable<PipelineResult["validator"]>,
  maintain: boolean,
): PipelineResult => ({
  maintain,
  response: new Response(null, { status: 304 }),
  validator,
});

/** Only anonymous, successful pages can reuse the opening revision. */
const shareableRevisionOrNull = (response: Response): string | null => {
  const revision = openingRevisionOrNull();
  if (
    response.status !== 200 ||
    response.headers.has("set-cookie") ||
    getCurrentCsrfToken()
  ) {
    return null;
  }
  return revision;
};

const tagContext = (variant: string, revision: string) =>
  publicPageTagContext(variant, getLocale(), revision);

/** An idle check consumes the same throttle interval as a full wake. */
const maintenanceAfterCheck = (due: number) => {
  if (due === 1) return true;
  claimOrganicMaintenanceWake();
  return false;
};

/** A tag match needs no settings. Without a safe revision the page stays private. */
const checkTagOrNull = async (
  variant: string,
  path: string,
  condition: string,
): Promise<PipelineResult | { context: string; revision: string } | null> => {
  const checkMaintenance = canCheckPublicMaintenance(path);
  const state = await readPublicPageRevisionOrNull(checkMaintenance);
  if (state === null) return null;
  const context = tagContext(variant, state.revision);
  const matched = matchingPublicPageTagOrNull(condition, context, nowMs());
  if (!matched) return { context, revision: state.revision };
  return notModified(
    matched,
    checkMaintenance && maintenanceAfterCheck(state.maintain),
  );
};

export const servePublicPage = async (
  variant: string,
  path: string,
  condition: string | null,
  render: () => Promise<PipelineResult>,
): Promise<PipelineResult> => {
  // A conditional request can resolve the site mode before the page renders.
  const clock = beginPublicPageDeadline();
  const check =
    condition === null
      ? "pending"
      : await checkTagOrNull(variant, path, condition);
  if (check === null) return render();
  if (check !== "pending" && "response" in check) return check;
  writeRequestField("publicPageOpening", check);

  const result = await render();
  const { response } = result;
  const revision = shareableRevisionOrNull(response);
  if (revision === null) return result;
  // A task can become due while the page renders.
  const checkMaintenance = result.maintain && canCheckPublicMaintenance(path);
  const after = await readPublicPageRevisionOrNull(checkMaintenance);
  // A concurrent write can mix two revisions in one page.
  if (revision !== after?.revision) return result;

  const maintain = checkMaintenance
    ? maintenanceAfterCheck(after.maintain)
    : result.maintain;
  const deadline = clock.until;
  const context =
    check === "pending" ? tagContext(variant, revision) : check.context;
  const validator = { deadline, tag: publicPageTag(context, deadline) };
  currentRequestStore()?.saveVerifiedPageRead?.(deadline);
  return condition?.trim() === "*"
    ? notModified(validator, maintain)
    : { maintain, response, validator };
};
