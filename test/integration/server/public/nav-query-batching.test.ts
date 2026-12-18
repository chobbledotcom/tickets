import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  childOf,
  setListingsMode,
  shopInMode,
  topLevel,
} from "#test/blackbox/categories/support.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  measureWarmRequest,
  recordQueries,
} from "#test-utils/record-queries.ts";
import {
  enablePublicSite,
  setReviewsPageEnabled,
} from "#test-utils/settings.ts";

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
    it("serves a warm home page in three calls without a boot probe", async () => {
      await enablePublicSite();
      const home = () => assertPublicHtml("/", 'href="/listings"');
      const { calls } = await measureWarmRequest(home, home);
      expect(calls).toBe(3);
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

      await app.submit("/admin/site", { homepageText: picture });
      await app.submit(
        "/admin/settings/appearance",
        { siteFooter: picture },
        "/admin/settings/site-footer",
      );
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
