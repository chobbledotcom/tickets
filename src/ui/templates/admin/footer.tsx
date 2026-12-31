// effects: pure
/**
 * Admin footer.
 *
 * `markAdminFooter()` runs while the page's nav renders, and the Layout's one
 * `renderAdminFooter()` call consumes and resets that flag. Without the reset
 * the footer leaks onto a later public-page render in the same isolate.
 *
 * The Chobble Tickets link sits in a span that grows to fill the row, so the
 * link itself stays only as wide as its text.
 */

import {
  getQueryLog,
  getQueryLogStartTime,
  isFooterDebugEnabled,
  type QueryLogEntry,
  sqlWallClockMs,
} from "#db/query-log-read.ts";
import { compact, reduce } from "#fp";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import {
  adminDestinationAllowed,
  adminPattern,
} from "#shared/admin-surface/index.ts";
import { type CacheStat, getAllCacheStats } from "#shared/cache/registry.ts";
import {
  currentRequestStore,
  storeSlot,
  withRequestStore,
} from "#shared/request/context.ts";
import { getUptimeSeconds } from "#shared/uptime.ts";
import type { SurfaceViewer } from "#templates/components/surface-link.tsx";

/** Data passed to the debug-details renderer */
export type DebugFooterData = {
  readonly renderTimeMs: number;
  readonly queries: QueryLogEntry[];
  readonly cacheStats: CacheStat[];
  readonly uptimeSeconds: number;
};

/** Set while an admin page renders so its footer is emitted by the Layout. Holds
 * the viewer's role to gate utility links (for example, the activity log is
 * staff-only, and the footer hides the guide from delivery agents). */
export type AdminFooterState = { surface: SurfaceViewer | null };

const ADMIN_FOOTER_SLOT = storeSlot(
  "adminFooter",
  (): AdminFooterState => ({ surface: null }),
);

/** Flag the current render as an admin page so its footer (with logout) shows,
 * recording the viewer's surface for the footer's role- and mode-aware links.
 * No-op outside a request: an ambient marker can never leak into the next one. */
export const markAdminFooter = (surface: SurfaceViewer): void => {
  withRequestStore((store) => ADMIN_FOOTER_SLOT.write(store, { surface }));
};

/** Total query work: the sum of every query's duration, counting concurrent
 * and batched queries in full. Pairs with the wall-clock figure to expose how
 * much of that work overlapped (the parallel factor). */
const sumDurations = reduce(
  (total: number, q: QueryLogEntry) => total + q.durationMs,
  0,
);

/** Render a single cache stat line */
const renderCacheStat = (stat: CacheStat): string =>
  stat.capacity
    ? `<li>${escapeHtml(stat.name)}: ${stat.entries}/${stat.capacity}</li>`
    : `<li>${escapeHtml(stat.name)}: ${stat.entries}</li>`;

/** The debug menu: a collapsible details/summary with render time, SQL queries
 * and cache stats. Shown in the footer only when query logging is active. */
export const debugDetailsHtml = (data: DebugFooterData): string => {
  const { renderTimeMs, queries, cacheStats, uptimeSeconds } = data;
  // Wall-clock time blocked on SQL (overlaps merged) vs. total query work
  // (durations summed). They diverge exactly when queries ran concurrently or
  // were batched, so `render = sqlWall + other` is a true, non-negative split
  // and `work / sqlWall` is the parallel factor.
  const sqlWallMs = sqlWallClockMs(queries);
  const sqlWorkMs = sumDurations(queries);
  const otherMs = renderTimeMs - sqlWallMs;
  const parallelFactor = sqlWallMs > 0 ? sqlWorkMs / sqlWallMs : 1;
  const totalCacheEntries = reduce(
    (total: number, s: CacheStat) => total + s.entries,
    0,
  )(cacheStats);

  return (
    `<details class="debug-menu">` +
    `<summary>${renderTimeMs.toFixed(0)}ms` +
    ` &middot; ${queries.length} quer${queries.length === 1 ? "y" : "ies"} ${sqlWallMs.toFixed(
      0,
    )}ms` +
    ` &middot; ${totalCacheEntries} cached` +
    ` &middot; up ${uptimeSeconds.toFixed(0)}s</summary>` +
    `<p>Render: ${renderTimeMs.toFixed(1)}ms` +
    ` (sql ${sqlWallMs.toFixed(1)}ms + other ${otherMs.toFixed(1)}ms)</p>` +
    (queries.length > 0
      ? `<p>SQL: ${sqlWorkMs.toFixed(1)}ms work across ${queries.length} quer${
          queries.length === 1 ? "y" : "ies"
        }, ${parallelFactor.toFixed(1)}&times; parallel</p>`
      : "") +
    (queries.length > 0
      ? `<details><summary>${t("admin.footer.sql_queries")}</summary><ul>` +
        queries
          .map(
            (q) =>
              `<li>${escapeHtml(q.sql)} &mdash; ${q.durationMs.toFixed(
                1,
              )}ms</li>`,
          )
          .join("") +
        "</ul></details>"
      : "") +
    (cacheStats.length > 0
      ? `<details><summary>${t(
          "admin.footer.caches",
        )} (${cacheStats.length})</summary><ul>` +
        cacheStats.map(renderCacheStat).join("") +
        "</ul></details>"
      : "") +
    "</details>"
  );
};

/** The footer's right-hand utility links, gated by role so none is a dead link.
 * The activity log and guide are staff-only (the guide links to owner and staff
 * pages). Logout is for everyone. */
const footerLinks = (surface: SurfaceViewer): string =>
  compact([
    adminDestinationAllowed("log", surface.adminLevel, surface.mode)
      ? `<a href="${adminPattern("log")}">${t("nav.log")}</a>`
      : null,
    adminDestinationAllowed("guide", surface.adminLevel, surface.mode)
      ? `<a href="${adminPattern("guide")}">${t("nav.guide")}</a>`
      : null,
    `<a href="${adminPattern("logout")}">${t("nav.logout")}</a>`,
  ]).join(" &middot; ");

/** Build the admin footer: Chobble link (plus the debug menu when present) on
 * the left, role-gated utility links on the right. */
export const adminFooterHtml = (
  debug: DebugFooterData | null,
  surface: SurfaceViewer,
): string =>
  `<footer class="admin-footer">` +
  `<div class="admin-footer-top">` +
  `<span class="admin-footer-brand"><a href="https://github.com/chobbledotcom/tickets">${t(
    "admin.footer.chobble_tickets",
  )}</a></span>` +
  `<div class="admin-footer-links">${footerLinks(surface)}</div>` +
  "</div>" +
  (debug
    ? `<div class="admin-footer-info">${debugDetailsHtml(debug)}</div>`
    : "") +
  "</footer>";

/**
 * Return the admin footer HTML when the current render is an admin page,
 * otherwise "". Called once from Layout so the footer joins the HTML string
 * before Response wrapping (avoiding response.text() on Bunny Edge). Consumes
 * and resets the admin-page flag.
 */
export const renderAdminFooter = (): string => {
  const store = currentRequestStore();
  const surface = store?.adminFooter?.surface ?? null;
  if (!store || !surface) return "";
  ADMIN_FOOTER_SLOT.write(store, ADMIN_FOOTER_SLOT.fresh());
  const debug = isFooterDebugEnabled()
    ? {
        cacheStats: getAllCacheStats(),
        queries: getQueryLog(),
        renderTimeMs: performance.now() - getQueryLogStartTime(),
        uptimeSeconds: getUptimeSeconds(),
      }
    : null;
  return adminFooterHtml(debug, surface);
};
