import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { executeWithoutCacheInvalidation } from "#db/client.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { handleRobotsTxt } from "#features/public/robots-txt.ts";
import { handleRequest } from "#routes";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockRequest } from "#test-utils/request.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

describeWithEnv(
  "server public > robots.txt settings failures",
  { db: true, triggers: true },
  () => {
    it("rethrows a settings failure that is not a missing table", async () => {
      // Only the missing-table case is the pre-setup state. Anything else is
      // a real failure and stays loud.
      using _stub = stub(settings, "loadKeys", () =>
        Promise.reject(new Error("database unreachable")),
      );
      await expect(handleRobotsTxt(mockRequest("/robots.txt"))).rejects.toThrow(
        "database unreachable",
      );
    });

    it("answers from the database until the settings table is gone", async () => {
      await enablePublicSite();
      const before = await handleRequest(mockRequest("/robots.txt"));
      expect(await before.text()).toBe(
        "User-agent: *\nAllow: /\nSitemap: https://localhost/sitemap.xml\n",
      );

      // A site before setup has no settings table: the public site feature
      // cannot be on, so robots.txt answers the default text instead of an
      // error — even when this process's snapshot still says the feature is
      // on, because a failed settings load never resets it.
      await executeWithoutCacheInvalidation(sql`DROP TABLE settings`);
      const response = await handleRequest(mockRequest("/robots.txt"));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(
        "User-agent: *\nAllow: /listings/\nDisallow: /\n",
      );
    });
  },
);
