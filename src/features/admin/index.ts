/**
 * Admin request routing.
 *
 * The area manifest owns lazy imports and message groups. This module folds it
 * into one router per URL segment, then handles authentication and request-only
 * footer state before dispatching the chosen area.
 */

import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { enableFooterDebug } from "#db/query-log.ts";
import { getSessionWithUser } from "#db/sessions.ts";
import { settingsVersionRead } from "#db/settings/cache.ts";
import { settings } from "#db/settings.ts";
import { once } from "#fp";
import { withMessageGroups } from "#i18n";
import { ADMIN_SHELL_MESSAGE_GROUPS } from "#locales/groups.ts";
import type { MessageGroup } from "#locales/message-groups.generated.ts";
import {
  ADMIN_AREA_LOADERS,
  type AdminAreaLoader,
} from "#routes/admin/area-loaders.ts";
import { isJsonApiPath } from "#routes/content-type-rules.ts";
import { createRouter } from "#routes/router.ts";
import type { PathMethodRoute } from "#routes/types.ts";
import { parseCookies } from "#routes/url.ts";
import { adminPathSegment } from "#shared/admin-surface/definitions.ts";
import type { AdminAreaId } from "#shared/admin-surface/ids.ts";
import { ADMIN_SURFACE } from "#shared/admin-surface.ts";
import { getSessionCookieName } from "#shared/cookies.ts";
import { writeRequestField } from "#shared/request-context.ts";
import { requireValue } from "#shared/required-value.ts";
import { isStaffRole } from "#types";

type AdminSegment = {
  load: () => Promise<PathMethodRoute>;
  messageGroups: readonly MessageGroup[];
};

const buildSegment = (
  segment: string,
  areas: readonly AdminAreaLoader[],
): AdminSegment => ({
  load: once(async () => {
    const maps = await Promise.all(areas.map((loader) => loader.load()));
    return createRouter(Object.assign({}, ...maps));
  }),
  messageGroups: [
    ...new Set([
      ...ADMIN_SHELL_MESSAGE_GROUPS,
      ...areas.flatMap((loader) => loader.messageGroupsFor(segment)),
    ]),
  ],
});

/** Build one lazy router per segment without importing any area handlers. */
const buildSegmentRouters = (): Record<string, AdminSegment> => {
  const pairs = Object.entries(ADMIN_SURFACE.areas).flatMap(
    ([id, segments]) => {
      const loader = ADMIN_AREA_LOADERS[id as AdminAreaId];
      return segments.map((segment) => ({ loader, segment }));
    },
  );
  const areasBySegment = Map.groupBy(pairs, ({ segment }) => segment);
  return Object.fromEntries(
    [...areasBySegment.entries()].map(([segment, entries]) => [
      segment,
      buildSegment(
        segment,
        entries.map(({ loader }) => loader),
      ),
    ]),
  );
};

const segmentRouters = buildSegmentRouters();

const routerForSegment = (segment: string) =>
  Object.hasOwn(segmentRouters, segment) ? segmentRouters[segment] : undefined;

/** Without a session lookup, the normal settings prefetch can start at once. */
export const adminSettingsLoaderOrNull = (
  request: Request,
  path: string,
): typeof settings.loadKeys | null => {
  const cookieName = getSessionCookieName();
  const token =
    routerForSegment(adminPathSegment(path)) &&
    parseCookies(request).get(cookieName);
  if (!token) return null;

  // A reload must use the same source as the version that caused it.
  return (keys) =>
    runWithPrimaryReads(async () => {
      const found = await getSessionWithUser(token, settingsVersionRead);
      writeRequestField("adminSessionLookup", { cookieName, found, token });
      await settings.loadKeys(keys);
    });
};

/** Route admin requests after authenticating known protected segments. */
export const routeAdmin: PathMethodRoute = async (request, path, method) => {
  // Unknown segments 404 before session work, so probes stay cheap.
  const segment = adminPathSegment(path);
  const segmentRouter = routerForSegment(segment);
  if (!segmentRouter) return null;

  const { getAuthenticatedSession } = await import("#routes/auth-session.ts");
  const session = await getAuthenticatedSession(request);
  // A record's GET /:tab must not claim a scanner JSON command.
  const json = isJsonApiPath(path);
  const handlers = json
    ? requireValue(segmentRouters.scanner, "The scanner has no router")
    : segmentRouter;
  if (!session && !json && segment !== "" && segment !== "login") {
    // Hand the login page the address the visitor asked for, so a successful
    // login returns here. An absent or unsafe target keeps the plain
    // dashboard landing.
    const { loginRedirect } = await import("#routes/response.ts");
    const { adminLoginPageHref, returnPathFromRequest } = await import(
      "#routes/admin/login-return.ts"
    );
    return loginRedirect(adminLoginPageHref(returnPathFromRequest(request)));
  }

  return await withMessageGroups(segmentRouter.messageGroups, async () => {
    // Query recording starts in prepareRequestEnvironment. Only staff can
    // see the footer that exposes it. Delivery agents and editors cannot.
    if (method === "GET" && session && isStaffRole(session.adminLevel)) {
      enableFooterDebug();
    }

    // Some area modules translate form schemas while their module evaluates.
    const router = await handlers.load();
    return router(request, path, method);
  });
};
