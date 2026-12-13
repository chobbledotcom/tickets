// effects: pure
import { hmacHashSync } from "#crypto/hashing.ts";
import { constantTimeEqual } from "#crypto/utils.ts";
import { once } from "#fp";
import { BUILD_COMMIT, BUILD_TIMESTAMP } from "#shared/build-info.ts";
import { isBotpoisonEnabled } from "#shared/config.ts";
import { isDemoMode } from "#shared/demo/mode.ts";
import { getEnv } from "#shared/env.ts";
import { START_DATE_FIELD } from "#shared/order-select.ts";
import { normalizePath } from "#shared/path.ts";
import { isUpdateInProgress } from "#shared/read-only-mode.ts";
import { SLUG_PARAM_SERVES } from "#shared/route-pattern.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";

/** Each route accepts at most one calendar date. Null means no query. */
const FIXED_PAGES: Readonly<Record<string, string | null>> = {
  "/": null,
  "/contact": null,
  "/feeds/listings.ics": null,
  "/feeds/listings.rss": null,
  "/feeds/news.rss": null,
  "/listings": "date",
  "/news": null,
  "/order": START_DATE_FIELD,
  "/reviews": null,
  "/sitemap.xml": null,
  "/terms": null,
};

const SLUG_PAGES: Readonly<Record<string, string | null>> = {
  "/category": "date",
  "/news": null,
  "/page": null,
};

const dateFieldForPage = (path: string): string | null | undefined => {
  const fixed = FIXED_PAGES[path];
  if (fixed !== undefined) return fixed;
  const slash = path.lastIndexOf("/");
  return SLUG_PARAM_SERVES.test(path.slice(slash + 1))
    ? SLUG_PAGES[path.slice(0, slash)]
    : undefined;
};

/** Null keeps private requests and unknown query fields on the normal route. */
export const publicPageVariantOrNull = (
  request: Request,
  url: URL,
): string | null => {
  if (
    request.method !== "GET" ||
    request.headers.has("cookie") ||
    request.headers.has("authorization") ||
    request.headers.has("proxy-authorization")
  ) {
    return null;
  }
  const field = dateFieldForPage(normalizePath(url.pathname));
  if (field === undefined) return null;
  const page = `${url.origin}${url.pathname}`;
  if (!url.search) return page;
  if (field === null || url.searchParams.size !== 1) return null;
  const date = url.searchParams.get(field);
  return date !== null && isIsoDate(date) ? `${page}?${field}=${date}` : null;
};

const release = once(() => [
  BUILD_COMMIT,
  BUILD_TIMESTAMP || crypto.randomUUID(),
]);

/** The revision covers database facts. The release covers bundled assets. */
export const publicPageTagContext = (
  variant: string,
  locale: string,
  revision: string,
): string =>
  JSON.stringify([
    release(),
    variant,
    locale,
    revision,
    isDemoMode(),
    isBotpoisonEnabled(),
    getEnv("GUIDE_VIDEOS"),
    getEnv("READ_ONLY_FROM"),
    isUpdateInProgress(),
  ]);

/** Sign only a successful shared representation. Its tag then proves existence. */
export const publicPageTag = (context: string, deadline: number): string => {
  const until =
    deadline === Number.POSITIVE_INFINITY ? "open" : String(deadline);
  const proof = hmacHashSync(`public-page:v1:${until}:${context}`);
  return `W/"p1.${until}.${proof}"`;
};

// RFC 9110 permits commas inside opaque tags and empty members in a list.
const ENTITY_TAG = /(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"/g;
const TAG_LIST = new RegExp(
  `^(?:[ \\t,]|${ENTITY_TAG.source}(?=[ \\t]*(?:,|$)))*$`,
);
const PUBLIC_TAG = /^(?:W\/)?"p1\.(open|\d{1,16})\.[A-Za-z0-9+/]{43}="$/;

const weakTag = (tag: string): string =>
  tag.startsWith("W/") ? tag : `W/${tag}`;

/** A wildcard cannot prove existence. The normal route must check it. */
export const matchingPublicPageTagOrNull = (
  ifNoneMatch: string | null,
  context: string,
  now: number,
): { deadline: number; tag: string } | null => {
  if (!ifNoneMatch || !TAG_LIST.test(ifNoneMatch)) return null;
  for (const [candidate] of ifNoneMatch.matchAll(ENTITY_TAG)) {
    const until = PUBLIC_TAG.exec(candidate)?.[1];
    if (until === undefined) continue;
    const deadline =
      until === "open" ? Number.POSITIVE_INFINITY : Number(until);
    if (deadline <= now) continue;
    const tag = publicPageTag(context, deadline);
    if (constantTimeEqual(weakTag(candidate), tag)) return { deadline, tag };
  }
  return null;
};
