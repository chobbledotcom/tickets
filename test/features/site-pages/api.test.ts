/**
 * Technical non-HTTP invariants for `src/features/site-pages/api-routes.ts`:
 * in-transaction concurrent parent-move rollback via SQLite trigger and
 * preserving pre-existing over-cap `terms` text on a silent `PUT {}`.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import { records } from "#db/record-table.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { putJson } from "#test-utils/api/admin-json.ts";
import { assertJson, expectApiError } from "#test-utils/assertions.ts";
import { createTestSitePage } from "#test-utils/db-helpers/misc.ts";
import { describeWithSitePages } from "#test-utils/feature-suites.ts";
import { racedBy, recordQueries } from "#test-utils/record-queries.ts";
import { apiRequest } from "#test-utils/session.ts";
import { settingsAsStored } from "#test-utils/settings.ts";

describeWithSitePages(
  "Admin API - Site Pages technical invariants",
  { db: true },
  () => {
    it("rolls the update transaction back when the parent move loses its eligibility check", async () => {
      const page = await createTestSitePage("visit", {
        content: "Old text",
        name: "Visit",
      });
      const target = await createTestSitePage("target", { name: "Target" });

      await execute(
        sql`CREATE TRIGGER race_site_page_parent
        AFTER UPDATE ON site_pages
        BEGIN
          INSERT INTO site_page_items (page_id, item_type, item_id, sort_order)
          SELECT id, 'page', NEW.id, 0
          FROM site_pages
          WHERE id != NEW.id
          LIMIT 1;
        END`,
      );
      try {
        await expectApiError(
          putJson(`/api/admin/site-pages/${page.id}`, {
            content: "New text",
            name: "Renamed",
            parent: target.id,
          }),
          400,
          t("site.pages.error.ineligible"),
        );
      } finally {
        await execute(sql`DROP TRIGGER IF EXISTS race_site_page_parent`);
      }

      const stored = await records.site_pages.find(page.id);
      expect([stored?.content, stored?.name]).toEqual(["Old text", "Visit"]);
    });

    it("checks the parent at save time for a repeated move and a move to the top level", async () => {
      const page = await createTestSitePage("child");
      const first = await createTestSitePage("first");
      const second = await createTestSitePage("second");
      const path = `/api/admin/site-pages/${page.id}`;
      const move = (parent: number | null, content: string) =>
        putJson(path, { content, parent });
      await assertJson(move(first.id, "Original"), 200);

      const race = (otherParent: number, requested: number | null) =>
        racedBy(
          () =>
            execute(
              sql`UPDATE site_page_items SET page_id = ${otherParent}
                  WHERE item_type = 'page' AND item_id = ${page.id}`,
            ),
          () => move(requested, "Changed"),
        );

      await expectApiError(
        race(second.id, first.id),
        400,
        t("site.pages.error.ineligible"),
      );
      const saved = await records.site_pages.find(page.id);
      expect(saved?.content).toBe("Original");

      const reply = await assertJson(race(first.id, null), 200);
      expect(reply).toMatchObject({
        page: { content: "Changed", parent: null },
      });
    });

    it("keeps pre-existing over-cap terms text when PUT sends an empty object", async () => {
      const existing = "y".repeat(MAX_TEXTAREA_LENGTH + 1);
      await settings.update.terms(existing);

      await assertJson<{ page: { content: string; name: string } }>(
        putJson("/api/admin/site-pages/terms", {}),
        200,
        (body) =>
          expect(body.page).toEqual({ content: existing, name: "terms" }),
      );
      await settingsAsStored();
      expect(settings.terms).toBe(existing);
    });

    it("hydrates a single site page parent with a narrow item_id edge read", async () => {
      const parent = await createTestSitePage("parent-narrow");
      const child = await createTestSitePage("child-narrow");
      await assertJson(
        putJson(`/api/admin/site-pages/${child.id}`, { parent: parent.id }),
        200,
      );
      const seen: string[] = [];
      const restore = recordQueries(seen);
      try {
        const body = await assertJson<{ page: { parent: number | null } }>(
          apiRequest(`/api/admin/site-pages/${child.id}`),
          200,
        );
        expect(body.page.parent).toBe(parent.id);
      } finally {
        restore();
      }
      expect(
        seen.some(
          (query) =>
            query.includes("FROM site_page_items") &&
            query.includes("item_type = 'page'") &&
            query.includes("item_id IN"),
        ),
      ).toBe(true);
    });
  },
);
