import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { enableFooterDebug } from "#db/query-log.ts";
import { withAdminSurface } from "#shared/admin-surface/context.ts";
import {
  adminFooterHtml,
  type DebugFooterData,
  debugDetailsHtml,
  markAdminFooter,
  renderAdminFooter,
} from "#templates/admin/footer.tsx";
import { testAdminSurface } from "#test-utils/admin-page-test.ts";
import {
  expectHtmlEscaped,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const OWNER_SURFACE = testAdminSurface("owner");
const EDITOR_SURFACE = testAdminSurface("editor");
const AGENT_SURFACE = testAdminSurface("agent");
const footerFor = (
  surface: ReturnType<typeof testAdminSurface>,
  debug: DebugFooterData | null = null,
): string => withAdminSurface(surface, () => adminFooterHtml(debug));

describe("admin footer templates", () => {
  describe("debugDetailsHtml", () => {
    const renderDebug = (
      options: Partial<DebugFooterData> & { renderTimeMs: number },
    ): string =>
      debugDetailsHtml({
        cacheStats: [],
        queries: [],
        uptimeSeconds: 0,
        ...options,
      });

    const sequentialQueries: DebugFooterData["queries"] = [
      { durationMs: 10, sql: "SELECT 1", startedAtMs: 0 },
      { durationMs: 15, sql: "SELECT 2", startedAtMs: 20 },
    ];

    const overlappingQueries: DebugFooterData["queries"] = [
      { durationMs: 30, sql: "SELECT 1", startedAtMs: 0 },
      { durationMs: 30, sql: "SELECT 2", startedAtMs: 5 },
    ];

    const bareHtml = renderDebug({ renderTimeMs: 10 });
    const sequentialHtml = renderDebug({
      queries: sequentialQueries,
      renderTimeMs: 50,
    });
    const overlappingHtml = renderDebug({
      queries: overlappingQueries,
      renderTimeMs: 40,
    });

    it("renders summary with render time", () => {
      const html = renderDebug({ renderTimeMs: 42.7 });
      assertStringIncludes(html, "43ms");
    });

    it("wraps content in a details/summary element", () => {
      expectIncludesAll(bareHtml, [
        "<details",
        "<summary>",
        "</summary>",
        "</details>",
      ]);
    });

    it("lists each query with its duration", () => {
      const html = renderDebug({
        queries: [
          { durationMs: 5.2, sql: "SELECT * FROM listings", startedAtMs: 0 },
          {
            durationMs: 3.1,
            sql: "SELECT * FROM users WHERE id = ?",
            startedAtMs: 10,
          },
        ],
        renderTimeMs: 20,
      });
      expectIncludesAll(html, [
        "SELECT * FROM listings",
        "5.2ms",
        "SELECT * FROM users WHERE id = ?",
        "3.1ms",
      ]);
    });

    it("escapes HTML in SQL strings", () => {
      const html = renderDebug({
        queries: [
          { durationMs: 1.0, sql: "SELECT '<script>' FROM t", startedAtMs: 0 },
        ],
        renderTimeMs: 10,
      });
      expectHtmlEscaped(html);
    });

    it("renders empty query list gracefully", () => {
      const html = renderDebug({ renderTimeMs: 5 });
      assertStringIncludes(html, "0 queries");
      assert(!html.includes("SQL queries"));
    });

    it("summary SQL time is the wall-clock union, not the sum of durations", () => {
      // Two sequential (disjoint) queries: union 10+15 = 25ms.
      assertStringIncludes(sequentialHtml, "2 queries 25ms");
    });

    it("summary counts concurrent queries' overlap only once", () => {
      // Two queries overlapping in wall-clock time: union [0,15] = 15ms, even
      // though the durations sum to 25ms. The summary reports the honest 15ms.
      const html = renderDebug({
        queries: [
          { durationMs: 10, sql: "SELECT 1", startedAtMs: 0 },
          { durationMs: 10, sql: "SELECT 2", startedAtMs: 5 },
        ],
        renderTimeMs: 50,
      });
      assertStringIncludes(html, "2 queries 15ms");
    });

    it("shows singular query for single query", () => {
      const html = renderDebug({
        queries: [{ durationMs: 5, sql: "SELECT 1", startedAtMs: 0 }],
        renderTimeMs: 20,
      });
      assertStringIncludes(html, "1 query 5ms");
    });

    it("breakdown splits render into wall-clock sql and other", () => {
      // Disjoint queries → wall-clock sql 50ms, leaving other 50ms of 100ms.
      const html = renderDebug({
        queries: [
          { durationMs: 30, sql: "SELECT 1", startedAtMs: 0 },
          { durationMs: 20, sql: "SELECT 2", startedAtMs: 30 },
        ],
        renderTimeMs: 100,
      });
      expectIncludesAll(html, ["sql 50.0ms", "other 50.0ms"]);
    });

    it("breakdown keeps other non-negative when queries overlap", () => {
      // Durations sum to 60ms but only 35ms of wall-clock ([0,35]); without the
      // union, other would be render − 60 = −10ms. With it, other is 5ms.
      expectIncludesAll(overlappingHtml, ["sql 35.0ms", "other 5.0ms"]);
    });

    it("reports total query work and the parallel factor", () => {
      // 60ms of work folded into 35ms wall-clock → 60/35 ≈ 1.7×.
      expectIncludesAll(overlappingHtml, [
        "60.0ms work across 2 queries",
        "1.7&times; parallel",
      ]);
    });

    it("reports a 1.0x parallel factor for sequential queries", () => {
      expectIncludesAll(sequentialHtml, [
        "25.0ms work across 2 queries",
        "1.0&times; parallel",
      ]);
    });

    it("omits the SQL work line when there are no queries", () => {
      assert(!bareHtml.includes("parallel"));
    });

    it("shows cache stats section", () => {
      const html = renderDebug({
        cacheStats: [
          { entries: 3, name: "sessions" },
          { capacity: 10000, entries: 150, name: "decrypt" },
        ],
        renderTimeMs: 10,
      });
      expectIncludesAll(html, [
        "Caches (2)",
        "sessions: 3",
        "decrypt: 150/10000",
      ]);
    });

    it("shows total cached entries in summary", () => {
      const html = renderDebug({
        cacheStats: [
          { entries: 5, name: "users" },
          { entries: 10, name: "listings" },
        ],
        renderTimeMs: 10,
      });
      assertStringIncludes(html, "15 cached");
    });

    it("omits cache section when no caches registered", () => {
      assert(!bareHtml.includes("Caches"));
    });

    it("escapes HTML in cache names", () => {
      const html = renderDebug({
        cacheStats: [{ entries: 1, name: "<script>" }],
        renderTimeMs: 10,
      });
      expectHtmlEscaped(html);
    });

    it("shows app uptime in whole seconds in the summary", () => {
      const html = renderDebug({
        renderTimeMs: 10,
        uptimeSeconds: 1234.7,
      });
      assertStringIncludes(html, "up 1235s");
    });
  });

  describe("adminFooterHtml", () => {
    it("renders a footer with the admin-footer class", () => {
      const html = footerFor(OWNER_SURFACE);
      expectIncludesAll(html, ['<footer class="admin-footer">', "</footer>"]);
    });

    it("links to the GitHub repo", () => {
      const html = footerFor(OWNER_SURFACE);
      expectIncludesAll(html, [
        'href="https://github.com/chobbledotcom/tickets"',
        "Chobble Tickets</a>",
      ]);
    });

    it("wraps the Chobble link in a span so it doesn't stretch the row", () => {
      const html = footerFor(OWNER_SURFACE);
      assertStringIncludes(
        html,
        '<span class="admin-footer-brand"><a href="https://github.com/chobbledotcom/tickets">Chobble Tickets</a></span>',
      );
    });

    it("staff see log, guide, and logout links separated by dots", () => {
      const html = footerFor(OWNER_SURFACE);
      expectIncludesAll(html, [
        '<div class="admin-footer-links">',
        '<a href="/admin/log">Log</a> &middot; <a href="/admin/guide">Guide</a> &middot; <a href="/admin/logout">Log out</a>',
      ]);
      assert(!html.includes('action="/admin/logout"'));
      assert(!html.includes("#log-out"));
    });

    it("editors get only logout (log and guide are staff-only)", () => {
      const html = footerFor(EDITOR_SURFACE);
      assert(!html.includes('href="/admin/log"'));
      assert(!html.includes('href="/admin/guide"'));
      assertStringIncludes(html, '<a href="/admin/logout">Log out</a>');
    });

    it("delivery agents get only logout (no log or guide they can't open)", () => {
      const html = footerFor(AGENT_SURFACE);
      assert(!html.includes('href="/admin/log"'));
      assert(!html.includes('href="/admin/guide"'));
      assertStringIncludes(html, '<a href="/admin/logout">Log out</a>');
    });

    it("omits the debug menu when no debug data is supplied", () => {
      const html = footerFor(OWNER_SURFACE);
      assert(!html.includes("debug-menu"));
    });

    it("includes the debug menu when debug data is supplied", () => {
      const html = footerFor(OWNER_SURFACE, {
        cacheStats: [],
        queries: [],
        renderTimeMs: 12,
        uptimeSeconds: 0,
      });
      expectIncludesAll(html, ["debug-menu", "12ms"]);
    });
  });

  describe("renderAdminFooter", () => {
    it("returns empty string when the page was not flagged as admin", async () => {
      await withRequestContext(async () => {
        expect(renderAdminFooter()).toBe("");
      });
    });

    it("renders the footer with logout once flagged, with no debug menu when query logging is off", async () => {
      await withRequestContext(async () => {
        withAdminSurface(OWNER_SURFACE, markAdminFooter);
        const html = renderAdminFooter();
        expectIncludesAll(html, [
          '<footer class="admin-footer">',
          '<a href="/admin/logout">Log out</a>',
          // The exact surface recorded by markAdminFooter drives the gated
          // links: a staff role gets the staff-only log/guide links.
          '<a href="/admin/log">Log</a>',
          '<a href="/admin/guide">Guide</a>',
        ]);
        assert(!html.includes("debug-menu"));
      });
    });

    it("renders only logout for a non-staff role flagged via the store", async () => {
      await withRequestContext(async () => {
        withAdminSurface(EDITOR_SURFACE, markAdminFooter);
        const html = renderAdminFooter();
        assertStringIncludes(html, '<a href="/admin/logout">Log out</a>');
        assert(!html.includes('href="/admin/log"'));
        assert(!html.includes('href="/admin/guide"'));
      });
    });

    it("consumes the flag so a later render is empty", async () => {
      await withRequestContext(async () => {
        withAdminSurface(OWNER_SURFACE, markAdminFooter);
        renderAdminFooter();
        expect(renderAdminFooter()).toBe("");
      });
    });

    it("includes the debug menu and uptime when footer debug is enabled", async () => {
      await withRequestContext(async () => {
        enableFooterDebug();
        withAdminSurface(OWNER_SURFACE, markAdminFooter);
        const html = renderAdminFooter();
        assertStringIncludes(html, "debug-menu");
        expect(html).toMatch(/up \d+s/);
      });
    });
  });
});
