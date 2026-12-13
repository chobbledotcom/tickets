import { runWithPublicPageReads } from "#db/public-page-reads.ts";
import { readPublicPageRevisionOrNull } from "#db/public-page-revision.ts";
import { canWakeOnRevalidation } from "#routes/app/rules.ts";
import { PUBLIC_PAGE_HEADERS } from "#shared/cache-headers.ts";
import { nowMs } from "#shared/now.ts";
import { beginPublicPageDeadline } from "#shared/public-page-deadline.ts";
import {
  matchingPublicPageTagOrNull,
  publicPageTag,
  publicPageTagContext,
} from "#shared/public-page-etag.ts";
import { getCurrentCsrfToken, getLocale } from "#shared/request-context.ts";

export type PipelineResult = { maintain: boolean; response: Response };

type PageValidator = { tag: string; deadline: number };
const VARY = PUBLIC_PAGE_HEADERS.join(", ");

const setCachePolicy = (
  response: Response,
  { tag, deadline }: PageValidator,
): Response => {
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

const notModified = (validator: PageValidator): Response =>
  setCachePolicy(new Response(null, { status: 304 }), validator);

export const servePublicPage = async (
  variant: string,
  path: string,
  condition: string | null,
  render: () => Promise<PipelineResult>,
): Promise<PipelineResult> => {
  const state = await readPublicPageRevisionOrNull(
    condition !== null && canWakeOnRevalidation(path),
  );
  if (state === null) return runWithPublicPageReads(render);
  const context = publicPageTagContext(variant, getLocale(), state.revision);
  const matched = matchingPublicPageTagOrNull(condition, context, nowMs());
  if (matched) {
    return {
      maintain: state.maintain === 1,
      response: notModified(matched),
    };
  }
  return runWithPublicPageReads(async () => {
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
    return {
      maintain: result.maintain,
      response:
        condition?.trim() === "*"
          ? notModified(validator)
          : setCachePolicy(response, validator),
    };
  });
};
