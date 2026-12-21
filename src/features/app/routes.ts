/**
 * The app router: the read-only guard, the prefix dispatch, and the check
 * for a body-bearing request. The prefixes are declared in `prefixes.ts`.
 */

import { BOOKING_STOCK_CONFLICT } from "#db/transaction-error.ts";
import { t, withMessageGroups } from "#i18n";
import { apiErrorResponse } from "#routes/api/cors.ts";
import {
  methodNotAllowed,
  notFoundResponse,
  plainResponse,
  publicPageResponse,
} from "#routes/response.ts";
import { getPrefix } from "#routes/settings-bundles.ts";
import type { PathMethodRoute } from "#routes/types.ts";
import { withLazyLogger } from "#shared/lazy-logger.ts";
import {
  invalidReadOnlyCutoffOrNull,
  isReadOnly,
  isUpdateInProgress,
} from "#shared/read-only-mode.ts";
import { readOnlyPage } from "#templates/public/errors.tsx";
import { missingPageRedirectOrNull } from "./missing-page-redirect.ts";
import type { PrefixRoute } from "./prefix-fold.ts";
import { prefixRoutes } from "./prefixes.ts";
import { readOnlyBlock } from "./read-only.ts";
import { isSetupPath } from "./rules.ts";

type CompletePathMethodRoute = (
  ...args: Parameters<PathMethodRoute>
) => Promise<Response>;

type AppRouteRequest = {
  method: string;
  path: string;
  request: Request;
};

/** Give complete app routes one named request value instead of four arguments. */
export const defineAppRoute =
  (
    handle: (route: AppRouteRequest) => Promise<Response>,
  ): CompletePathMethodRoute =>
  (request, path, method) =>
    handle({ method, path, request });

/** Read-only mode message. */
const READ_ONLY_MESSAGE = "This site is in read-only mode";

const readOnlyResponses = {
  // Update mode answers 503: payment providers and the SMS gateway redeliver
  // a webhook that gets a non-2xx answer.
  api: (updating: boolean): Response =>
    updating
      ? apiErrorResponse(t("public.update_in_progress.message"), 503)
      : apiErrorResponse(READ_ONLY_MESSAGE, 403),
  page: (): Promise<Response> => publicPageResponse(readOnlyPage, 503),
} as const;

/** The route a prefix serves, or undefined when no prefix owns it. */
const routeFor = (prefix: string): PrefixRoute | undefined =>
  Object.hasOwn(prefixRoutes, prefix) ? prefixRoutes[prefix] : undefined;

/** Whether a body-bearing request can route here: the setup
 * router, or a prefix route that serves a body-bearing method. Coarse by
 * design — deeper 404s (missing slugs, unknown admin tabs) still need the
 * database. */
export const servesBodyRequests = (path: string): boolean => {
  if (isSetupPath(path)) return true;
  const route = routeFor(getPrefix(path));
  return route !== undefined && !route.getOnly;
};

/** Only the route table knows which paths below a prefix exist. An exact
 * page has no table and never serves a child path. */
const routeToPrefix = async ({
  request,
  path,
  method,
}: AppRouteRequest): Promise<Response | null> => {
  const prefix = getPrefix(path);
  const route = routeFor(prefix);
  if (!route) return null;
  if (route.getOnly === "exact" && method !== "GET") {
    return path === `/${prefix}` ? methodNotAllowed(["GET"]) : null;
  }
  const earlyResponse = route.beforeMessages(path, method);
  if (earlyResponse) return earlyResponse;
  return withMessageGroups(route.messageGroups, () =>
    route.handler(request, path, method),
  );
};

/** A probe outside the write routes needs neither a body nor a themed 404. */
export const unservedBodyResponse = defineAppRoute(
  async (route) =>
    (await routeToPrefix(route)) ?? new Response(null, { status: 404 }),
);

/** A HEAD request can use a saved redirect without a call to the GET handler. */
const canUseSavedRedirect = (response: Response | null, method: string) =>
  !response ||
  response.status === 404 ||
  (method === "HEAD" && response.status === 405);

/** Route main application requests after setup is complete. A page that is
 * missing, whichever handler found it so, redirects when a redirect leaves
 * it. */
export const routeMainApp = async (
  route: AppRouteRequest,
): Promise<Response> => {
  const { path, method } = route;
  if (isReadOnly()) {
    const updating = isUpdateInProgress();
    const blocked = readOnlyBlock(path, method, updating);
    if (blocked === "api") return readOnlyResponses.api(updating);
    if (blocked === "page") return readOnlyResponses.page();
  } else {
    const invalidCutoff = invalidReadOnlyCutoffOrNull();
    if (invalidCutoff !== null) {
      void withLazyLogger(({ ErrorCode, logError }) =>
        logError({
          code: ErrorCode.DATA_INVALID,
          detail: `READ_ONLY_FROM unparseable: ${invalidCutoff}`,
        }),
      );
    }
  }

  const response = await routeToPrefix(route).catch((error: unknown) => {
    if (
      !(
        error instanceof Error && error.message.includes(BOOKING_STOCK_CONFLICT)
      )
    ) {
      throw error;
    }
    return withMessageGroups(["common"], async () => {
      const answer = path.startsWith("/api/")
        ? apiErrorResponse
        : plainResponse;
      return answer(t("error.stock_reserved"), 409);
    });
  });
  if (canUseSavedRedirect(response, method)) {
    const redirect = await missingPageRedirectOrNull(path, method);
    if (redirect) return redirect;
  }
  return response ?? notFoundResponse();
};
