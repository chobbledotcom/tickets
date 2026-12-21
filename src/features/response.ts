/**
 * Response builder utilities for route handlers
 */

import { addPageImageUrls } from "#db/image-urls.ts";
import { settingsRead } from "#db/settings/read.ts";
import type {
  AdminDestinationId,
  AdminPathParams,
} from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { PRIVATE_NO_STORE } from "#shared/cache-headers.ts";
import { buildFlashCookie, type FlashLevel } from "#shared/cookies.ts";
import {
  appendIframeParam,
  getRequestId,
  getRequestTrace,
} from "#shared/request-context.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import {
  localDestinationPath,
  localDestinationUrlOrNull,
} from "#shared/url-safety.ts";
import { ErrorAlert } from "#templates/components/error.tsx";
import {
  databaseBusyPage,
  MIGRATION_IN_PROGRESS_REFRESH_SECONDS,
  migrationInProgressPage,
  notFoundPage,
  siteNotActivatedPage,
  TEMPORARY_ERROR_REFRESH_SECONDS,
  temporaryErrorPage,
} from "#templates/public/errors.tsx";

/**
 * Shared TextEncoder for pre-encoding string response bodies to Uint8Array.
 * Bunny Edge's runtime intermittently fails to decode JS string bodies
 * ("Unknown: error decoding response body"). Pre-encoding to bytes
 * bypasses the runtime's string-to-UTF8 path entirely.
 */
const encoder = new TextEncoder();
export const encodeBody = (text: string): ArrayBuffer =>
  encoder.encode(text).buffer as ArrayBuffer;

/** One response builder of a kind: a body, and a status that defaults to 200. */
export type EncodedResponse = (body: string, status?: number) => Response;

/**
 * A response of one kind, ready to take a body. Every kind we send is text we
 * built ourselves, so the charset is always UTF-8.
 */
const encodedResponse =
  (contentType: string): EncodedResponse =>
  (body, status = 200) =>
    new Response(encodeBody(body), {
      headers: { "content-type": `${contentType}; charset=utf-8` },
      status,
    });

/**
 * Hand on something that was loaded, unless it came back as a Response. A
 * Response is already the answer — a 404, a 400 — so it goes straight back.
 */
export const orResponse = async <T>(
  loaded: T | Response,
  use: ResponseHandler<[value: T]>,
): Promise<Response> => (loaded instanceof Response ? loaded : use(loaded));

/** Create HTML response */
export const htmlResponse: EncodedResponse = encodedResponse("text/html");

/**
 * Respond with a rendered public page. The page renders the site footer, so
 * the footer's img#N references resolve like the page's own before the page
 * renders. The lookup no-ops outside a request. A failed lookup still renders
 * the page: an unresolved img#N falls back to its alt text.
 */
export const publicPageResponse = async (
  renderPage: () => string,
  status = 200,
): Promise<Response> => {
  try {
    await addPageImageUrls([settingsRead.siteFooter]);
  } catch {
    // The database is unavailable. The footer shows its alt text instead.
  }
  return htmlResponse(renderPage(), status);
};

const staticPublicPage =
  (renderPage: () => string, status: number): (() => Promise<Response>) =>
  () =>
    publicPageResponse(renderPage, status);

/** Create 404 not found response. */
export const notFoundResponse = staticPublicPage(notFoundPage, 404);

/** Create 503 response while site setup is incomplete. */
export const siteNotActivatedResponse = staticPublicPage(
  siteNotActivatedPage,
  503,
);

type RequestErrorResponse = (method: string) => Promise<Response>;

// A refresh loads the URL as GET. It cannot preserve a submitted form.
const requestErrorResponse =
  (
    page: (autoRefresh: boolean) => string,
    retryAfterSeconds: number,
  ): RequestErrorResponse =>
  async (method) =>
    withHeaders(
      await publicPageResponse(
        () => page(method === "GET" || method === "HEAD"),
        503,
      ),
      {
        "cache-control": PRIVATE_NO_STORE,
        "retry-after": `${retryAfterSeconds}`,
      },
    );

export const temporaryErrorResponse: RequestErrorResponse =
  requestErrorResponse(temporaryErrorPage, TEMPORARY_ERROR_REFRESH_SECONDS);

export const databaseBusyResponse: RequestErrorResponse = requestErrorResponse(
  databaseBusyPage,
  TEMPORARY_ERROR_REFRESH_SECONDS,
);

/**
 * Create "migration in progress" response, shown while another isolate runs a
 * database migration and pre-migration backup. 503 with an auto-refresh, like
 * temporaryErrorResponse, but with a message that explains the wait instead of
 * presenting it as an error.
 */
export const migrationInProgressResponse = async (): Promise<Response> =>
  withHeaders(await publicPageResponse(migrationInProgressPage, 503), {
    "cache-control": PRIVATE_NO_STORE,
    "retry-after": `${MIGRATION_IN_PROGRESS_REFRESH_SECONDS}`,
  });

const htmlRedirect = (
  status: 301 | 302 | 303,
  location: string,
  cookie?: string,
): Response =>
  new Response(null, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      location,
      ...(cookie ? { "set-cookie": cookie } : {}),
    },
    status,
  });

/**
 * A successful write must lead to a fresh GET, not a repeat submission.
 */
export const redirectResponse = (url: string, cookie?: string): Response =>
  htmlRedirect(
    getRequestTrace()?.method === "POST" ? 303 : 302,
    url.startsWith("/") ? appendIframeParam(url) : url,
    cookie,
  );

export const loginRedirect = (url: string, cookie?: string): Response =>
  htmlRedirect(302, appendIframeParam(url), cookie);

export { methodNotAllowed } from "#shared/method-not-allowed.ts";

/**
 * Create a 301 redirect response to a saved address. A path of this site keeps
 * the iframe marker. A whole external URL is left as saved.
 */
export const permanentRedirectResponse = (target: string): Response =>
  htmlRedirect(301, appendIframeParam(target));

/** Options for redirect */
export type RedirectOpts = {
  status?: number;
  formId?: string;
  cookie?: string;
  form?: URLSearchParams;
  result?: string;
  /** Override the flash level. Defaults to success/error from `succeeded`. */
  level?: FlashLevel;
};

type RedirectFeedback = [
  message: string,
  succeeded: boolean,
  opts?: RedirectOpts,
];

type UrlRedirect = (url: string, ...feedback: RedirectFeedback) => Response;

type AdminRedirect = <Id extends AdminDestinationId>(
  endpoint: Id,
  params: AdminPathParams<Id>,
  ...feedback: RedirectFeedback
) => Response;

/**
 * The dispatcher renders the form in the same request. If the target has no
 * HTML page, the response still explains the refusal.
 */
export class FormRefusal extends Response {
  constructor(
    readonly page: URL,
    readonly message: string,
    status = 422,
  ) {
    super(encodeBody(String(ErrorAlert({ children: message }))), {
      headers: {
        "cache-control": PRIVATE_NO_STORE,
        "content-type": "text/html; charset=utf-8",
      },
      status,
    });
  }
}

const applyRedirectForm = (url: URL, formId: string): URL => {
  const next = new URL(`#${formId.replace(/^#/, "")}`, url);
  next.searchParams.set("form", formId);
  return next;
};

const localTarget = (target: string, submitted?: string | null): URL => {
  const destination = localDestinationUrlOrNull(submitted);
  if (destination?.pathname.startsWith("/admin/")) return destination;
  const fallback = localDestinationUrlOrNull(target === "" ? "/" : target);
  if (!fallback) throw new TypeError("Invalid redirect URL");
  return fallback;
};

/** A submitted return address cannot choose which page receives the draft. */
export const redirect: UrlRedirect = (url, message, succeeded, opts) => {
  const returnUrl = succeeded ? opts?.form?.get("returnUrl") : null;
  const u = localTarget(url, returnUrl);
  if (!succeeded) {
    const page = opts?.formId ? applyRedirectForm(u, opts.formId) : u;
    const refusal = new FormRefusal(page, message, opts?.status);
    return opts?.cookie ? withCookie(refusal, opts.cookie) : refusal;
  }
  const flashId = getRequestId();
  u.searchParams.set("flash", flashId);
  const destination = opts?.formId ? applyRedirectForm(u, opts.formId) : u;
  const flash = buildFlashCookie(
    flashId,
    message,
    succeeded,
    opts?.result,
    opts?.level,
  );
  const response = htmlRedirect(
    opts?.status === 302 ? 302 : 303,
    appendIframeParam(localDestinationPath(destination)),
    flash,
  );
  if (opts?.cookie) withCookie(response, opts.cookie);
  return response;
};

/** Redirect to a declared admin destination with the existing flash and form rules. */
export const adminRedirect: AdminRedirect = (
  endpoint,
  params,
  message,
  succeeded,
  opts,
) => redirect(adminPath(endpoint, params), message, succeeded, opts);

/** Refuse the submission on its own form. */
export const errorRedirect = (
  url: string,
  message: string,
  formId?: string,
  status = 422,
): Response =>
  redirect(url, message, false, { ...(formId ? { formId } : {}), status });

const committedRedirect =
  (level: "error" | "info") =>
  (url: string, message: string): Response =>
    redirect(url, message, true, { level });

export const infoRedirect = committedRedirect("info");

/** A write took effect, but another step failed. Reload must not repeat it. */
export const warningRedirect = committedRedirect("error");

const jsonBody = encodedResponse("application/json");

/** Create JSON response */
export const jsonResponse = (data: unknown, status = 200): Response =>
  jsonBody(JSON.stringify(data), status);

/** Create plain text response */
export const plainResponse: EncodedResponse = encodedResponse("text/plain");

/** Create iCalendar response */
export const icsResponse: EncodedResponse = encodedResponse("text/calendar");

/** Create RSS/XML response */
export const rssResponse: EncodedResponse = encodedResponse(
  "application/rss+xml",
);

/**
 * Build a file-download response: the body, a fixed content-type, and a
 * `Content-Disposition: attachment` header that names the download. The caller
 * already validates `filename` (a constrained backup, catalog, or CSV name).
 * It is therefore quoted directly without RFC 5987 encoding.
 */
export const downloadResponse = (
  body: BodyInit,
  filename: string,
  contentType: string,
): Response =>
  new Response(body, {
    headers: {
      "content-disposition": `attachment; filename="${filename}"`,
      "content-type": contentType,
    },
  });

/**
 * Set headers on a built response.
 * Takes a response the app built: a redirect or fetched response has
 * immutable headers.
 * Mutates headers in-place to avoid re-reading the response body.
 */
export const withHeaders = (
  response: Response,
  headers: Record<string, string>,
): Response => {
  for (const [name, value] of Object.entries(headers)) {
    response.headers.set(name, value);
  }
  return response;
};

/**
 * Add cookie header to response.
 * Mutates headers in-place to avoid re-reading the response body.
 */
export const withCookie = (response: Response, cookie: string): Response => {
  response.headers.append("set-cookie", cookie);
  return response;
};
