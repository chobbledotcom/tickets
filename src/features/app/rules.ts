import { lazyRef } from "#fp";
import { shouldBufferRequestBody } from "#routes/content-type-rules.ts";
import { getCleanUrl } from "#routes/middleware.ts";
import {
  emptyCustomCssResponse,
  isCssResponse,
} from "#routes/public/custom-css.ts";
import {
  bufferRequestBody,
  type RequestTransform,
} from "#routes/request-body.ts";
import { registerCacheReset } from "#shared/cache-registry.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { isPathUnder } from "#shared/url-safety.ts";

const CUSTOM_CSS_PATH = "/custom.css";

/** Buffer request bodies that handlers read after asynchronous setup. */
export const bufferRequestIfNeeded: RequestTransform = (request) =>
  shouldBufferRequestBody(request)
    ? bufferRequestBody(request)
    : Promise.resolve(request);

/** Admin pages share the first database call and record SQL for the footer. */
export const isAdminPageRequest = (method: string, prefix: string): boolean =>
  method === "GET" && prefix === "admin";

const ORGANIC_MAINTENANCE_THROTTLE_MS = 60_000;
const ORGANIC_UNSAFE_PREFIXES = [
  "/address-lookup",
  "/api",
  "/calculate",
  "/gwallet",
  "/join",
  PUBLIC_PAGES.order.path,
  "/pay",
  "/payment",
  "/renew",
  "/scheduled",
  "/setup",
  "/sms",
  "/ticket",
  "/v1",
  "/wallet",
] as const;

const shouldRunOrganicMaintenance = (
  method: string,
  path: string,
  status: number,
): boolean =>
  (method === "GET" || method === "HEAD") &&
  ((status >= 200 && status < 300) || status === 304) &&
  !ORGANIC_UNSAFE_PREFIXES.some((prefix) => isPathUnder(path, prefix));

const [getNextOrganicWake, setNextOrganicWake] = lazyRef(() => 0);

registerCacheReset(() => {
  setNextOrganicWake(null);
});

export const canCheckPublicMaintenance = (path: string): boolean =>
  path !== PUBLIC_PAGES.sitemap.path &&
  Date.now() >= getNextOrganicWake() &&
  shouldRunOrganicMaintenance("GET", path, 304);

export const claimOrganicMaintenanceWake = (time = Date.now()): boolean => {
  if (time < getNextOrganicWake()) return false;
  setNextOrganicWake(time + ORGANIC_MAINTENANCE_THROTTLE_MS);
  return true;
};

/** Run maintenance after a safe response when this isolate's wake is due. */
export const runOrganicMaintenanceWhenDue = async (
  method: string,
  path: string,
  status: number,
  run: () => void | Promise<void>,
  time = Date.now(),
): Promise<void> => {
  if (
    !shouldRunOrganicMaintenance(method, path, status) ||
    !claimOrganicMaintenanceWake(time)
  ) {
    return;
  }
  await run();
};

/** A clean location for a tracked GET URL, or null when no redirect is needed. */
export const trackingRedirectLocation = (
  url: URL,
  method: string,
): string | null => (method === "GET" ? getCleanUrl(url) : null);

/** Public drafts stay on the same page. Admin drafts stay inside the admin area. */
export const withDraftPage = async (
  source: string,
  page: string,
  refusal: Response,
  render: (admin: boolean) => Promise<Response>,
): Promise<Response> => {
  const admin = source.startsWith("/admin/");
  const allowed = admin ? isPathUnder(page, "/admin") : source === page;
  return allowed ? render(admin) : refusal;
};

/** Setup owns its root path and every path below it. */
export const isSetupPath = (path: string): boolean =>
  path === "/setup" || path.startsWith("/setup/");

/** Whether the settings-version read can start before database setup. */
export const shouldPrefetchSettings = (path: string): boolean =>
  !isSetupPath(path);

const isRedirectResponse = (response: Response): boolean =>
  response.status >= 300 && response.status < 400;

/** Never return an HTML system page where the browser expects custom CSS. */
export const ensureCustomCssResponse = (
  path: string,
  response: Response,
): Response =>
  path === CUSTOM_CSS_PATH &&
  response.status !== 405 &&
  !isRedirectResponse(response) &&
  !isCssResponse(response)
    ? emptyCustomCssResponse()
    : response;
