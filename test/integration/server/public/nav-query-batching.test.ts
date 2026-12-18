import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  childOf,
  setListingsMode,
  shopInMode,
  topLevel,
} from "#test/blackbox/categories/support.ts";
import type { App } from "#test/blackbox/driver.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import {
  measureWarmRequest,
  recordQueries,
} from "#test-utils/record-queries.ts";
import {
  enablePublicSite,
  setReviewsPageEnabled,
} from "#test-utils/settings.ts";

const setHomeAndFooter = async (app: App, picture: string) => {
  await app.submit("/admin/site", { homepageText: picture });
  await app.submit(
    "/admin/settings/appearance",
    { siteFooter: picture },
    "/admin/settings/site-footer",
  );
};

const recordPublicPage = async (path: string, ...expected: string[]) => {
  const seen: string[] = [];
  const restore = recordQueries(seen);
  try {
    const html = await assertPublicHtml(path, ...expected);
    const menu = seen.filter((sql) => sql.includes("FROM site_pages"));
    expect(menu).toHaveLength(1);
    expect(menu[0]).toContain("FROM news_posts");
    return { html, menu: menu[0], seen };
  } finally {
    restore();
  }
};

describeWithEnv(
  "server public > nav read batching",
  { db: true, triggers: true },
  () => {
    it("serves a warm home page with just the two revision checks", async () => {
      await enablePublicSite();
      // Let due maintenance commit before the two visits to the same revision.
      await assertPublicHtml("/listings");
      const home = () => assertPublicHtml("/", 'href="/listings"');
      const { calls } = await measureWarmRequest(home, home);
      expect(calls).toBe(2);
    });

    it("reads only news and root links for a plain home or listings menu", async () => {
      await enablePublicSite();
      await setReviewsPageEnabled(false);
      for (const path of ["/", "/listings"]) {
        const { menu, seen } = await recordPublicPage(path, 'href="/listings"');
        expect(menu?.split(" | ")).toHaveLength(2);
        expect(
          seen.filter((sql) => sql.includes("FROM news_posts")),
        ).toHaveLength(1);
        expect(seen.join(" ")).not.toContain("FROM reviews");
      }
    });

    it("refreshes the warm menu and pictures after a peer edit", async () => {
      const app = await shopInMode("submenu");
      const category = await topLevel(app, "Concerts");
      const image = await makeImage("Concert");
      const picture = `![Concert](img#${image.id})`;
      await setHomeAndFooter(app, picture);
      const url = `src="/image/${image.filename}"`;
      const link = `href="/category/${category.slug}"`;
      const peer = rawDbClient();
      const seen: string[] = [];
      const restore = recordQueries(seen);
      const visit = async (calls: number) => {
        const start = seen.length;
        const html = await assertPublicHtml("/");
        expect(seen.length - start).toBe(calls);
        expect(seen[start]).toContain("pragma_schema_version");
        expect(seen.at(-1)).toContain("pragma_schema_version");
        return html;
      };
      try {
        for (const calls of [3, 2]) {
          const html = await visit(calls);
          expect(html).toContain(link);
          expect(html.split(url)).toHaveLength(3);
        }
        await peer.batch([
          { args: [category.id], sql: "DELETE FROM categories WHERE id = ?" },
          { args: [image.id], sql: "DELETE FROM images WHERE id = ?" },
        ]);
        for (const calls of [3, 2]) {
          const html = await visit(calls);
          expect(html).not.toContain(link);
          expect(html).not.toContain(url);
          expect(html).toContain("Concert");
        }
      } finally {
        restore();
      }
    });

    it("keeps category links, reviews and images in the same home page read", async () => {
      const app = await shopInMode("submenu");
      const first = await topLevel(app, "Shows");
      const second = await topLevel(app, "Classes");
      const child = await childOf(app, first.id, "Evening");
      await setReviewsPageEnabled(true);
      const image = await makeImage("Poster");
      const picture = `![Poster](img#${image.id})`;
      const url = `src="/image/${image.filename}"`;
      const link = (slug: string) => `href="/category/${slug}"`;
      const checkHome = async (...expected: string[]) => {
        const { html, seen, menu } = await recordPublicPage("/", ...expected);
        expect(seen).toHaveLength(3);
        expect(menu).toContain("FROM reviews");
        expect(seen.at(-1)).toContain("pragma_schema_version");
        return { html, menu };
      };

      const categories = await checkHome(link(first.slug), link(second.slug));
      expect(categories.html.indexOf(link(first.slug))).toBeLessThan(
        categories.html.indexOf(link(second.slug)),
      );
      expect(categories.html).not.toContain(link(child.slug));
      expect(categories.menu).toContain("FROM categories");
      expect(categories.menu).not.toContain("FROM images");

      await setHomeAndFooter(app, picture);
      const both = await checkHome(url, link(first.slug));
      expect(both.html.split(url)).toHaveLength(3);
      expect(both.menu).toContain("FROM images");

      await setListingsMode(app, "default");
      const images = await checkHome(url, 'href="/listings"');
      expect(images.menu).not.toContain("FROM categories");
      expect(images.html).not.toContain(link(first.slug));
    });
  },
);
