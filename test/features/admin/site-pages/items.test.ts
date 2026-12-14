/**
 * Direct technical test for `src/features/admin/site-pages-data.ts`:
 * an empty-named page (`""`) keeps its blank label while a dangling
 * `site_page_items` edge renders `"(missing)"`. Neither state can be seeded
 * through the HTTP forms or JSON API.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addPageItem } from "#db/site-page-items.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { createTestSitePage } from "#test-utils/db-helpers/misc.ts";
import { describeWithSitePages } from "#test-utils/feature-suites.ts";
import { adminGet } from "#test-utils/session.ts";

describeWithSitePages(
  "admin site-page items technical fallbacks",
  { db: true },
  () => {
    it("keeps an empty page name blank while flagging a dangling target as missing", async () => {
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
    });
  },
);
