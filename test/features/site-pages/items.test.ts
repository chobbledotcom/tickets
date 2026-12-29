/**
 * Direct technical tests for `src/features/site-pages/admin-routes.ts` and
 * `src/features/site-pages/admin-data.ts`:
 * - empty-named page (`""`) keeps its blank label while a dangling
 *   `site_page_items` edge renders `"(missing)"` in admin and is skipped cleanly
 *   on public `/page/:slug` (neither state can be seeded through HTTP)
 * - `GET /admin/site/pages` reads only nav columns without selecting
 *   `sitePage.content`.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { getDb } from "#db/client.ts";
import type { SqlStatement } from "#db/sql.ts";
import { addPageItem } from "#features/site-pages/items-db.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { createTestSitePage } from "#test-utils/db-helpers/misc.ts";
import { describeWithSitePages } from "#test-utils/feature-suites.ts";
import { adminGet } from "#test-utils/session.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

describeWithSitePages(
  "admin site-page technical invariants",
  { db: true },
  () => {
    it("keeps an empty page name blank in admin while skipping a dangling target on public HTTP", async () => {
      await enablePublicSite();
      const page = await createTestSitePage("labels", { name: "Labels" });
      const blank = await createTestSitePage("blank-page", { name: "" });
      await addPageItem(page.id, "page", blank.id);
      await addPageItem(page.id, "listing", 999_999);

      const html = await expectHtmlResponse(
        await adminGet(`/admin/site/pages/${page.id}/items`),
        200,
      );
      expect(html.match(/\(missing\)/g) ?? []).toHaveLength(1);
      expect(html).toContain("<td>Page</td><td></td>");

      const publicPage = await createApp(inProcess).get("/page/labels");
      expect(publicPage.status).toBe(200);
      expect(publicPage.html).toContain("<h1>Labels</h1>");
      expect(publicPage.html).not.toContain('href="/ticket/');
    });

    it("lists admin site pages from nav columns without selecting full content rows", async () => {
      await createTestSitePage("nav-only", {
        content: "Body that list must not read",
        name: "Nav Only",
      });
      const db = getDb();
      const realExecute = db.execute.bind(db);
      using _noFullRead = stub(db, "execute", (statement: SqlStatement) =>
        statement.sql.includes("sitePage.content")
          ? Promise.reject(new Error("The list page must not read full rows"))
          : realExecute(statement),
      );

      const html = await expectHtmlResponse(
        await adminGet("/admin/site/pages"),
        200,
      );
      expect(html).toContain("/page/nav-only");
    });
  },
);
