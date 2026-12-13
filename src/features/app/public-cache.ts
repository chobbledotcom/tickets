import { runWithPublicPageReads } from "#db/public-page-reads.ts";
import { readPublicPageRevisionOrNull } from "#db/public-page-revision.ts";
import { nowMs } from "#shared/now.ts";
import {
  beginPublicPageDeadline,
  publicPageDeadline,
} from "#shared/public-page-deadline.ts";
import {
  matchingPublicPageTagOrNull,
  publicPageTag,
  publicPageTagContext,
} from "#shared/public-page-etag.ts";
import { getCurrentCsrfToken, getLocale } from "#shared/request-context.ts";

export type PipelineResult = { maintain: boolean; response: Response };

type PageValidator = { tag: string; deadline: number };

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
  response.headers.append(
    "vary",
    "Accept-Language, Cookie, Authorization, Proxy-Authorization",
  );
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
  const revision = await readPublicPageRevisionOrNull();
  if (revision === null) return runWithPublicPageReads(render);
  const context = publicPageTagContext(variant, getLocale(), revision);
  const matched = matchingPublicPageTagOrNull(condition, context, nowMs());
  if (matched) {
    return {
      maintain: path !== "/sitemap.xml",
      response: notModified(matched),
    };
  }
  return runWithPublicPageReads(async () => {
    beginPublicPageDeadline();
    const result = await render();
    const { response } = result;
    if (
      response.status !== 200 ||
      response.headers.has("set-cookie") ||
      getCurrentCsrfToken()
    )
      return result;
    // A concurrent write can mix two revisions in one page.
    if (revision !== (await readPublicPageRevisionOrNull())) return result;
    const deadline = publicPageDeadline();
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
