/**
 * The app router: the read-only guard, the prefix dispatch, and the check
 * for a body-bearing request. The prefixes are declared in `prefixes.ts`.
 */

import { BOOKING_STOCK_CONFLICT } from "#db/transaction-error.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import { getPrefix } from "#features/app/settings-bundles.ts";
import {
  notFoundResponse,
  plainResponse,
  redirectResponse,
} from "#features/http/response.ts";
import type { PathMethodRoute } from "#features/http/types.ts";
import { missingPageRedirectOrNull } from "#features/redirects/missing-page.ts";
import { t, withMessageGroups } from "#i18n";
import { withLazyLogger } from "#shared/logger/lazy.ts";
import {
  invalidReadOnlyCutoffOrNull,
  siteMode,
} from "#shared/read-only-mode.ts";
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
  page: (): Response => redirectResponse("/read-only"),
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

/** Route one request to its prefix handler, or answer 404. */
const routeToPrefix = async ({
  request,
  path,
  method,
}: AppRouteRequest): Promise<Response> => {
  const route = routeFor(getPrefix(path));
  if (!route) return notFoundResponse();
  // A GET-only prefix answers no other method, before its gate or handler.
  if (route.getOnly && method !== "GET") return notFoundResponse();
  const earlyResponse = route.beforeMessages(path, method);
  if (earlyResponse) return earlyResponse;
  return await withMessageGroups(
    route.messageGroups,
    async () =>
      (await route.handler(request, path, method)) ?? notFoundResponse(),
  );
};

/** Route main application requests after setup is complete. A page that is
 * missing, whichever handler found it so, redirects when a redirect leaves
 * it. */
export const routeMainApp = async (
  route: AppRouteRequest,
): Promise<Response> => {
  const { path, method } = route;
  const mode = siteMode();
  const blocked = readOnlyBlock(path, method, mode);
  if (blocked === "api") return readOnlyResponses.api(mode === "updating");
  if (blocked === "page") return readOnlyResponses.page();
  if (mode === "normal") {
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
  return response.status === 404
    ? ((await missingPageRedirectOrNull(path, method)) ?? response)
    : response;
};
