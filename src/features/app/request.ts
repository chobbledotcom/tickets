import {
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
import { once } from "#fp";
import { withMessageGroups } from "#i18n";
import { SETUP_MESSAGE_GROUPS } from "#locales/groups.ts";
import { apiError, apiErrorResponse } from "#routes/api/cors.ts";
import { isJsonApiPath } from "#routes/content-type-rules.ts";
import {
  applySecurityHeaders,
  contentTypeRejectionResponse,
  getSecurityHeaders,
} from "#routes/middleware.ts";
import { requestScopedHandler } from "#routes/request-scopes.ts";
import {
  FormRefusal,
  migrationInProgressResponse,
  redirectResponse,
  siteNotActivatedResponse,
  withCookie,
  withHeaders,
} from "#routes/response.ts";
import {
  getPrefix,
  SYSTEM_LAYOUT_SETTINGS,
  settingsForPath,
} from "#routes/settings-bundles.ts";
import { parseCookies, parseRequest } from "#routes/url.ts";
import { PRIVATE_NO_STORE } from "#shared/cache-headers.ts";
import {
  loadEffectiveDomain,
  seedEffectiveDomainHost,
} from "#shared/config.ts";
import {
  clearFlashCookie,
  parseFlashValue,
} from "#shared/cookies.ts";
import {
  hasFlash,
  setConflictPage,
  setFlashContext,
  setFlashFormId,
} from "#shared/flash-context.ts";
import { clearSavedFormData } from "#shared/forms/saved-data.ts";
import {
  createRequestTimer,
  logRequest,
} from "#shared/logger.ts";
import { reportMaintenanceFailure } from "#shared/maintenance/report.ts";
import { normalizePath } from "#shared/path.ts";
import { publicPageVariantOrNull } from "#shared/public-page-etag.ts";
import { detectIframeMode } from "#shared/request-context.ts";
import {
  finishResponse,
  type PipelineResult,
  servePublicPage,
} from "./public-cache.ts";
import { handleRoutingError } from "./routing-error.ts";
import {
  defineAppRoute,
  routeMainApp,
  servesBodyRequests,
  unservedBodyResponse,
} from "./routes.ts";
import {
  bufferRequestIfNeeded,
  ensureCustomCssResponse,
  isAdminPageRequest,
  isSetupPath,
  runOrganicMaintenanceWhenDue,
  shouldPrefetchSettings,
  trackingRedirectLocation,
  withDraftPage,
} from "./rules.ts";

const loadSetupRoutes = once(async () =>
  (await import("#routes/setup.ts")).createSetupRouter(
    settings.setup.isComplete,
  ),
);

/** The static asset and health routes, loaded only when a request reaches
 * them. Keeping them out of the eager import graph avoids pulling the
 * sitemap's DB graph into every module that imports `#routes`. */
const loadStaticRoutes = once(
  async () => (await import("#routes/static.ts")).routeStatic,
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
  const { adminSettingsLoaderOrNull } = await import("#routes/admin/index.ts");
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
  const flashId = url.searchParams.get("flash");
  const flashRaw = flashId
    ? parseCookies(request).get(`flash_${flashId}`)
    : null;
  const flash = flashRaw ? parseFlashValue(flashRaw) : null;
  if (flash) setFlashContext(flash);

  return flash ? flashId : null;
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

const isRecoveryPage = (page: Response): boolean =>
  (page.ok || page.status === 409) &&
  !(page instanceof FormRefusal) &&
  page.headers.get("content-type")?.startsWith("text/html") === true &&
  !page.headers.has("content-disposition");

/** A public form can only render its own page. An authenticated draft must
 * stay in the admin area. Never follow a redirect or return a download. */
const renderRefusal = (
  request: Request,
  source: string,
  refusal: FormRefusal,
): Promise<Response> => {
  const path = normalizePath(refusal.page.pathname);
  return withDraftPage(source, path, refusal, (admin) =>
    renderDraft(request, path, refusal, admin),
  );
};

const renderDraft = async (
  request: Request,
  path: string,
  refusal: FormRefusal,
  admin: boolean,
): Promise<Response> => {
  const { pathname, search, searchParams } = refusal.page;
  const pageRequest = new Request(new URL(pathname + search, request.url), {
    headers: request.headers,
  });
  if (admin && refusal.status === 409) {
    setConflictPage(pathname + search + refusal.page.hash);
  }
  setFlashContext({ error: refusal.message });
  setFlashFormId(searchParams.get("form"));
  const page = await routeMainApp({
    method: "GET",
    path,
    request: pageRequest,
  });
  // A stale edit can now require a delete retry. Only an explicit conflict
  // can name that page. Never pass the edit draft to the next form.
  if (
    admin &&
    request.method === "POST" &&
    refusal.status === 409 &&
    page instanceof FormRefusal &&
    page.status === 409
  ) {
    clearSavedFormData();
    return renderRefusal(pageRequest, path, page);
  }
  if (!isRecoveryPage(page)) return refusal;
  return new Response(page.body, {
    headers: refusal.headers,
    status: refusal.status,
  });
};

const routeAndFinalize: RequestStep<Response> = async (
  request,
  url,
  path,
  method,
) => {
  const reading = method === "GET" || method === "HEAD";
  const consumedFlashId = reading ? applyFlashFromCookie(request, url) : null;
  const answer = await handleRequestInternal(request, path, method);
  if (answer.status === 415 && !answer.body) return unsupportedMedia(path);
  const response =
    answer instanceof FormRefusal &&
    (!reading || normalizePath(answer.page.pathname) !== path)
      ? await renderRefusal(request, path, answer)
      : answer;

  if (consumedFlashId && hasFlash()) {
    withCookie(response, clearFlashCookie(consumedFlashId));
  }
  return applySecurityHeaders(response, path);
};

const unsupportedMedia = async (path: string): Promise<Response> => {
  if (!isJsonApiPath(path)) return contentTypeRejectionResponse();
  const error =
    path.startsWith("/api/") && !path.startsWith("/api/admin/")
      ? apiError
      : apiErrorResponse;
  return applySecurityHeaders(error("Invalid Content-Type", 415), path);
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
    const response =
      (await (await loadStaticRoutes())(request, path, method)) ??
      (await unservedBodyResponse(request, path, method));
    return {
      maintain: false,
      response: withHeaders(response, getSecurityHeaders("/unserved")),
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
  const adminPage = isAdminPageRequest(method, getPrefix(path));
  const adminLoader = adminPage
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
    const { maintain } = result;
    if (
      (method !== "GET" && method !== "HEAD") ||
      result.response.status >= 400
    ) {
      result.response.headers.set("cache-control", PRIVATE_NO_STORE);
    }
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
): Promise<Response> => {
  const response = finishResponse(await processRequest(request, clientIp));
  if (request.method !== "HEAD" || !response.body) return response;
  await response.body.cancel();
  return new Response(null, response);
};
