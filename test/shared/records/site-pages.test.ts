/**
 * Technical record-command invariants for `sitePageRecord`: reserved-slug rule,
 * racing delete before update, and shared-transaction rollback when activity
 * logging fails.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { sitePageRecord, sitePageRule } from "#features/site-pages/record.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestSitePage } from "#test-utils/db-helpers/misc.ts";
import { withExpectedError } from "#test-utils/mocks.ts";
import {
  expectNotFoundAfterRacingDelete,
  testMissingUpdate,
} from "#test-utils/record-commands.ts";
import { describeRuleCases } from "#test-utils/rule-cases.ts";

const pageInput = (slug: string, name = "About us") => ({
  content: "",
  hidden: false,
  metaDescription: "",
  metaTitle: "",
  name,
  slug,
});

describeRuleCases("the site page rule", sitePageRule, [
  [
    "refuses a slug the public site reserves",
    pageInput("news"),
    "That slug is reserved — please choose another.",
  ],
  ["accepts a slug the public site does not reserve", pageInput("about"), null],
]);

describeWithEnv("records > site-pages", { db: true }, () => {
  testMissingUpdate(sitePageRecord, pageInput("gone"));

  it("answers not-found when the page is deleted before the write", async () => {
    const page = await createTestSitePage("vanishing");

    await expectNotFoundAfterRacingDelete(
      () => execute(sql`DELETE FROM site_pages WHERE id = ${page.id}`),
      () => sitePageRecord.update(page.id, pageInput("vanishing")),
    );
  });

  it("rolls back the page when activity logging fails in the shared transaction", async () => {
    await execute(sql`
      CREATE TRIGGER fail_site_page_activity_log
      BEFORE INSERT ON activity_log
      BEGIN
        SELECT RAISE(ABORT, 'activity log write failed');
      END
    `);

    await expect(
      withExpectedError(() => sitePageRecord.create(pageInput("rolled-back"))),
    ).rejects.toThrow("activity log write failed");
    expect(await sitePageRecord.getAll()).toEqual([]);
  });
});
