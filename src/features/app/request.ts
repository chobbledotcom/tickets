import { DatabaseBusyError } from "#db/busy-error.ts";
import {
  classifyDatabaseError,
  databaseErrorFingerprint,
  isDatabaseError,
} from "#db/errors.ts";
import {
  MigrationInProgressError,
  MissingSettingsTableError,
} from "#db/migrations/errors.ts";
import {
  publicPageCache,
  runWithPublicPageReads,
} from "#db/public-page-reads.ts";
import { enableQueryLog } from "#db/query-log.ts";
import { settings } from "#db/settings.ts";
import { assertSettingsReadsDeclared } from "#db/settings-audit.ts";
import {
  getPrefix,
  SYSTEM_LAYOUT_SETTINGS,
  settingsForPath,
} from "#features/app/settings-bundles.ts";
import { isValidContentType } from "#features/http/content-type-rules.ts";
import {
  applyAdminApiCacheHeaders,
  applySecurityHeaders,
  contentTypeRejectionResponse,
} from "#features/http/middleware.ts";
import { requestScopedHandler } from "#features/http/request-scopes.ts";
import {
  databaseBusyResponse,
  migrationInProgressResponse,
  redirectResponse,
  siteNotActivatedResponse,
  temporaryErrorResponse,
  withCookie,
} from "#features/http/response.ts";
import { parseCookies, parseRequest } from "#features/http/url.ts";
import { once } from "#fp";
import { withMessageGroups } from "#i18n";
import { SETUP_MESSAGE_GROUPS } from "#locales/groups.ts";
import {
  loadEffectiveDomain,
  seedEffectiveDomainHost,
} from "#shared/config.ts";
import {
  clearFlashCookie,
  clearSessionCookie,
  parseFlashId,
  parseFlashValue,
  readFlashCookie,
} from "#shared/cookies.ts";
import { setFlashContext } from "#shared/flash/context.ts";
import { FormParams } from "#shared/forms/data.ts";
import {
  clearSavedFormData,
  setSavedFormData,
} from "#shared/forms/saved-data.ts";
import { takeForm } from "#shared/forms/stash.ts";
import {
  createRequestTimer,
  ErrorCode,
  formatRequestError,
  logError,
  logRequest,
} from "#shared/logger/index.ts";
import { reportMaintenanceFailure } from "#shared/maintenance/report.ts";
import { publicPageVariantOrNull } from "#shared/public/page-etag.ts";
import { redactPath } from "#shared/redact-path.ts";
import { detectIframeMode } from "#shared/request/context.ts";
import { SessionKeyError } from "#shared/session/private-key.ts";
import { getRethrowErrors } from "#shared/test-overrides.ts";
import {
  finishResponse,
  type PipelineResult,
  servePublicPage,
} from "./public-cache.ts";
import { defineAppRoute, routeMainApp, servesBodyRequests } from "./routes.ts";
import {
  bufferRequestIfNeeded,
  ensureCustomCssResponse,
  isAdminPageRequest,
  isSetupPath,
  runOrganicMaintenanceWhenDue,
  shouldPrefetchSettings,
  trackingRedirectLocation,
} from "./rules.ts";

const loadSetupRoutes = once(async () =>
  (await import("#features/setup/routes.ts")).createSetupRouter(
    settings.setup.isComplete,
  ),
);

/** The static asset and health routes, loaded only when a request reaches
 * them. Keeping them out of the eager import graph avoids pulling the
 * sitemap's DB graph into every module that imports `#routes`. */
const loadStaticRoutes = once(
  async () => (await import("#features/public/static.ts")).routeStatic,
);

const handleRequestInternal = defineAppRoute(
  async ({ request, path, method }) => {
    if (isSetupPath(path)) {
      const setupResponse = await withMessageGroups(
        SETUP_MESSAGE_GROUPS,
        async () => {
          const routeSetup = await loadSetupRoutes();
          return await routeSetup(request, path, method);
        },
      );
      if (setupResponse) return setupResponse;
    }

    if (!(await settings.setup.isComplete())) {
      return isSetupPath(path)
        ? redirectResponse("/setup")
        : await siteNotActivatedResponse();
    }

    return routeMainApp({ method, path, request });
  },
);

const migrationPage = async (): Promise<Response> => {
  try {
    await settings.loadKeys(SYSTEM_LAYOUT_SETTINGS);
  } catch (error) {
    // A database that cannot supply the layout must not hide the migration notice.
    if (!isDatabaseError(error)) throw error;
  }
  return migrationInProgressResponse();
};

// Keep the admin route registry off the public cold path.
const loadAdminOpener = once(async () => {
  const { adminSettingsLoaderOrNull } = await import(
    "#features/admin/index.ts"
  );
  return adminSettingsLoaderOrNull;
});

const initializeDatabaseForPath = async (
  path: string,
  keys: readonly string[],
  batchVersion: boolean,
): Promise<Response | ReadonlyMap<string, string> | undefined> => {
  const publicRender = publicPageCache() !== undefined;
  if (!publicRender && !batchVersion && shouldPrefetchSettings(path)) {
    settings.prefetchVersion();
  }
  try {
    // Static routes do not need the migration modules.
    const { initDb } = await import("#db/migrations.ts");
    return await initDb({
      allowMissingSettings: isSetupPath(path),
      ...(publicRender ? { pageKeys: keys } : {}),
    });
  } catch (error) {
    if (error instanceof MissingSettingsTableError) {
      return await siteNotActivatedResponse();
    }
    if (error instanceof MigrationInProgressError) {
      return await migrationPage();
    }
    throw error;
  }
};

const logAndReturn = (
  response: Response,
  method: string,
  path: string,
  getElapsed: () => number,
): Response => {
  logRequest({
    durationMs: getElapsed(),
    method,
    path,
    status: response.status,
  });
  return response;
};

const applyFlashFromCookie = (request: Request, url: URL): string | null => {
  const flashId = parseFlashId(url.searchParams.get("flash"));
  if (flashId === null) return null;
  const flashRaw = readFlashCookie(parseCookies(request), flashId);
  if (flashRaw === undefined) return null;
  const parsed = parseFlashValue(flashRaw);
  if (parsed) {
    const { formToken, ...flash } = parsed;
    setFlashContext(flash);
    if (formToken) {
      const stashed = takeForm(formToken);
      if (stashed) setSavedFormData(new FormParams(stashed));
    }
  }
  return flashId;
};

const runOrganicMaintenanceAfterResponse = (
  method: string,
  path: string,
  response: Response,
): Promise<void> =>
  runOrganicMaintenanceWhenDue(method, path, response.status, async () => {
    try {
      const [{ MAINTENANCE_TASKS }, { maintenance }] = await Promise.all([
        import("#shared/maintenance/registry.ts"),
        import("#shared/maintenance/runner.ts"),
      ]);
      await maintenance.runOrganic(MAINTENANCE_TASKS);
    } catch (error) {
      reportMaintenanceFailure("organic maintenance failed", error);
    }
  });

type RequestStep<T> = (
  request: Request,
  url: URL,
  path: string,
  method: string,
) => Promise<T>;

const routeAndFinalize: RequestStep<Response> = async (
  request,
  url,
  path,
  method,
) => {
  const consumedFlashId = applyFlashFromCookie(request, url);
  const response = await handleRequestInternal(request, path, method);

  if (consumedFlashId) {
    withCookie(response, clearFlashCookie(consumedFlashId));
  }
  return applySecurityHeaders(response, path);
};

const handleRoutingError = async (
  error: unknown,
  method: string,
  path: string,
): Promise<Response> => {
  if (error instanceof DatabaseBusyError) {
    logError({
      code: ErrorCode.DB_BUSY,
      detail: formatRequestError(method, path, error),
      error,
    });
    return await databaseBusyResponse(method);
  }

  const kind = classifyDatabaseError(error);
  const code = isDatabaseError(error)
    ? ErrorCode.DB_CONNECTION
    : ErrorCode.CDN_REQUEST;
  logError({
    code,
    detail: formatRequestError(method, path, error),
    error,
    // A transport failure's message names the connection's IP, port, and
    // database host, so the report must group by kind and route instead.
    fingerprint: databaseErrorFingerprint(kind, code, method, redactPath(path)),
  });
  if (
    getRethrowErrors() &&
    !(error instanceof SessionKeyError) &&
    !Deno.env.get("TEST_EXPECT_ERROR")
  ) {
    throw error;
  }
  if (error instanceof SessionKeyError) {
    return redirectResponse("/admin", clearSessionCookie());
  }
  return await temporaryErrorResponse(method);
};

const runRequestPipeline: RequestStep<PipelineResult> = async (
  request,
  url,
  path,
  method,
) => {
  // A body-bearing request to a path no route serves is a bot probe. 404 it
  // before the body read: the read waits out the connection and reports a
  // CDN error for a scanner.
  if (method !== "GET" && method !== "HEAD" && !servesBodyRequests(path)) {
    return {
      maintain: false,
      response: new Response(null, { status: 404 }),
    };
  }

  const bufferedRequest = await bufferRequestIfNeeded(request);

  const staticResponse = await (await loadStaticRoutes())(
    bufferedRequest,
    path,
    method,
  );
  if (staticResponse) {
    return {
      maintain: false,
      response: await applySecurityHeaders(staticResponse, path),
    };
  }

  const cleanLocation = trackingRedirectLocation(url, method);
  if (cleanLocation) {
    return {
      maintain: false,
      response: new Response(null, {
        headers: { location: cleanLocation },
        status: 301,
      }),
    };
  }

  const keys = settingsForPath(path);
  const validContent = isValidContentType(bufferedRequest, path);
  const prefix = getPrefix(path);
  const adminPage = isAdminPageRequest(method, prefix);
  const adminForm = method === "POST" && prefix === "admin" && validContent;
  const adminLoader =
    adminPage || adminForm
      ? (await loadAdminOpener())(bufferedRequest, path)
      : null;
  const boot = await initializeDatabaseForPath(
    path,
    keys,
    adminLoader !== null,
  );
  if (boot instanceof Response) return { maintain: false, response: boot };
  if (adminPage) enableQueryLog();
  const loadKeys = adminLoader ?? settings.loadKeys;
  await loadKeys(keys, boot);
  loadEffectiveDomain(url);

  if (!validContent) {
    return {
      maintain: false,
      response: contentTypeRejectionResponse(),
    };
  }

  const response = await routeAndFinalize(bufferedRequest, url, path, method);
  assertSettingsReadsDeclared(`${method} ${path}`);
  return { maintain: true, response };
};

const routeWithCache: RequestStep<PipelineResult> = async (
  request,
  url,
  path,
  method,
) => {
  seedEffectiveDomainHost(url);
  const variant = publicPageVariantOrNull(request, url);
  const render = () => runRequestPipeline(request, url, path, method);
  const route = async (): Promise<PipelineResult> => {
    try {
      if (variant === null) return await render();
      return await servePublicPage(
        variant,
        path,
        request.headers.get("if-none-match"),
        render,
      );
    } catch (error) {
      return {
        maintain: true,
        response: await handleRoutingError(error, method, path),
      };
    }
  };
  return variant === null ? route() : runWithPublicPageReads(route);
};

/** Run the application request pipeline. */
const processRequest = requestScopedHandler(
  async (request): Promise<PipelineResult> => {
    const { url, path, method } = parseRequest(request);
    const getElapsed = createRequestTimer();
    detectIframeMode(url);
    clearSavedFormData();

    const result = await routeWithCache(request, url, path, method);
    applyAdminApiCacheHeaders(result.response, path);
    const { maintain } = result;
    const response = logAndReturn(
      ensureCustomCssResponse(path, result.response),
      method,
      path,
      getElapsed,
    );
    if (maintain) {
      await runOrganicMaintenanceAfterResponse(method, path, response);
    }
    return response === result.response ? result : { maintain, response };
  },
);

/** Handle one request inside every request-scoped store. */
export const handleRequest = async (
  request: Request,
  clientIp?: string,
): Promise<Response> => finishResponse(await processRequest(request, clientIp));
