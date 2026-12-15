import { readPublicPageRevisionOrNull } from "#db/public-page-revision.ts";
import { canWakeOnRevalidation } from "#routes/app/rules.ts";
import {
  PRIVATE_NO_STORE,
  PUBLIC_PAGE_HEADERS,
} from "#shared/cache-headers.ts";
import { nowMs } from "#shared/now.ts";
import { beginPublicPageDeadline } from "#shared/public-page-deadline.ts";
import {
  matchingPublicPageTagOrNull,
  publicPageTag,
  publicPageTagContext,
} from "#shared/public-page-etag.ts";
import { getCurrentCsrfToken, getLocale } from "#shared/request-context.ts";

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

export const servePublicPage = async (
  variant: string,
  path: string,
  condition: string | null,
  render: () => Promise<PipelineResult>,
): Promise<PipelineResult> => {
  const state = await readPublicPageRevisionOrNull(
    condition !== null && canWakeOnRevalidation(path),
  );
  if (state === null) return render();
  const context = publicPageTagContext(variant, getLocale(), state.revision);
  const matched = matchingPublicPageTagOrNull(condition, context, nowMs());
  if (matched) return notModified(matched, state.maintain === 1);
  const clock = beginPublicPageDeadline();
  const result = await render();
  const { response } = result;
  if (
    response.status !== 200 ||
    response.headers.has("set-cookie") ||
    getCurrentCsrfToken()
  )
    return result;
  // A concurrent write can mix two revisions in one page.
  const after = await readPublicPageRevisionOrNull();
  if (state.revision !== after?.revision) return result;
  const deadline = clock.until;
  const validator = { deadline, tag: publicPageTag(context, deadline) };
  return condition?.trim() === "*"
    ? notModified(validator, result.maintain)
    : { ...result, validator };
};
