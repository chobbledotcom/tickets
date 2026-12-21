/**
 * Public news surfaces: `/news`, `/news/:slug`, `/feeds/news.rss`, `<head>`
 * RSS feed link gating, `img#id` resolution, and single/multi-image galleries.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { PREVIEW_IMAGES } from "#scripts/preview/fixtures.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { ADMIN_NEWS, createNewsPostForm } from "#test/blackbox/news/support.ts";
import { openShop, uploadImage } from "#test/blackbox/seed.ts";
import {
  activityLog,
  boxText,
  followed,
  refusedPage,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const LISTINGS_RSS_LINK =
  '<link rel="alternate" type="application/rss+xml" title="Listings" href="/feeds/listings.rss" />';
const LISTINGS_ICS_LINK =
  '<link rel="alternate" type="text/calendar" title="Listings" href="/feeds/listings.ics" />';
const NEWS_FEED_LINK =
  '<link rel="alternate" type="application/rss+xml" title="News" href="/feeds/news.rss" />';

/** Send an unauthenticated public GET request. */
const visit = (path: string) => createApp(inProcess).get(path);

describeWithEnv("blackbox > public news", { db: true }, () => {
  it("gates public /news and /feeds/news.rss when empty, then serves list, slug updates, RSS, and head links", async () => {
    const { api, app } = await openShop();

    // Prepare the head pages so every public page serves 200.
    expect(
      (
        await api.post("/api/admin/site-pages", {
          name: "About",
          slug: "about",
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await api.put("/api/admin/site-pages/contact", {
          content: "Contact us",
        })
      ).status,
    ).toBe(200);
    expect(
      (await api.put("/api/admin/site-pages/terms", { content: "Some terms" }))
        .status,
    ).toBe(200);

    // With site on and zero posts: /news, /news/:slug, and /feeds/news.rss all 404;
    // no public page advertises the news RSS feed.
    expect((await visit("/news")).status).toBe(404);
    expect((await visit("/news/no-such-post")).status).toBe(404);
    const emptyRss = await visit("/feeds/news.rss");
    expect(emptyRss.status).toBe(404);
    expect(emptyRss.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    expectIncludesAll(emptyRss.html, [
      "<title>Not Found</title>",
      "<h1>Not Found</h1>",
    ]);
    expect(emptyRss.html).not.toContain("<rss");

    const headPages = ["/", "/listings", "/page/about", "/contact", "/terms"];
    for (const path of headPages) {
      const page = await visit(path);
      expect(page.status).toBe(200);
      expectIncludesAll(page.html, [LISTINGS_RSS_LINK, LISTINGS_ICS_LINK]);
      expect(page.html).not.toContain('href="/feeds/news.rss"');
    }

    // Create posts at pinned timestamps, including a same-moment tie-breaker.
    using time = new FakeTime("2026-07-01T10:00:00.000Z");
    const older = await createNewsPostForm(app, { name: "Older News" });
    time.tick(86_400_000);
    const newer = await createNewsPostForm(app, {
      content: "It is **finally** here",
      metaDescription: 'News about "things" & fun',
      metaTitle: "Launch | Acme",
      name: "Tom & Jerry <launch>",
      snippet: 'Snippet with "quotes" & ampersands',
    });
    const sameMoment = await createNewsPostForm(app, {
      content: "Tied timestamp post",
      name: "Same-Moment Tiebreak",
    });

    const untitledList = await visit("/news");
    expect(untitledList.status).toBe(200);
    expect(untitledList.html).toContain("<title>News</title>");

    const untitledRss = await visit("/feeds/news.rss");
    expect(untitledRss.status).toBe(200);
    expectIncludesAll(untitledRss.html, [
      "<title>News</title>",
      "<description>News from News</description>",
      "<title>Older News</title>",
      "<description></description>",
    ]);

    // Bare post falls back to its name as title and emits no meta description or gallery.
    const plainPost = await visit(`/news/${older.slug}`);
    expect(plainPost.status).toBe(200);
    expect(plainPost.html).toContain("<title>Older News</title>");
    expect(plainPost.html).not.toContain('name="description"');
    expect(plainPost.html).not.toContain("news-gallery");

    // Set website title and verify list, tie-break order, post SEO/date/markdown, RSS, and head links.
    await app.submit("/admin/site", { websiteTitle: "Acme & Co" });

    const titledList = await visit("/news");
    expectIncludesAll(titledList.html, [
      "<title>News - Acme &amp; Co</title>",
      'class="card news-card"',
      '</a><a class="card news-card"',
      `href="/news/${newer.slug}"`,
      'class="card-name"',
      "Snippet with &quot;quotes&quot; &amp; ampersands",
    ]);
    expect(titledList.html).toMatch(
      /<span class="card-name">Older News<\/span>\s*<\/span>/,
    );
    expect(titledList.html).not.toContain("<h1>Acme &amp; Co</h1>");
    expect(titledList.html).not.toContain('<div class="prose">');
    expect(titledList.html.indexOf("Same-Moment Tiebreak")).toBeLessThan(
      titledList.html.indexOf("Tom &amp; Jerry"),
    );
    expect(titledList.html.indexOf("Tom &amp; Jerry")).toBeLessThan(
      titledList.html.indexOf("Older News"),
    );

    const titledPost = await visit(`/news/${newer.slug}`);
    expectIncludesAll(titledPost.html, [
      '<div class="prose"><h1>Tom &amp; Jerry &lt;launch&gt;</h1>',
      '<p class="news-post-date"><em>Thursday 2 July 2026</em></p>',
      "<strong>finally</strong>",
      "<title>Launch | Acme - Acme &amp; Co</title>",
      '<meta name="description" content="News about &quot;things&quot; &amp; fun" />',
    ]);
    expect(titledPost.html).not.toContain("10:00");
    expect(titledPost.html.match(/<h1/g)).toHaveLength(1);

    const titledRss = await visit("/feeds/news.rss");
    const link = `https://localhost/news/${newer.slug}`;
    expectIncludesAll(titledRss.html, [
      '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
      '    <atom:link href="https://localhost/feeds/news.rss" rel="self" type="application/rss+xml" />',
      "<title>Acme &amp; Co</title>",
      "<description>News from Acme &amp; Co</description>",
      "<title>Tom &amp; Jerry &lt;launch&gt;</title>",
      "<description>Snippet with &quot;quotes&quot; &amp; ampersands</description>",
      `<link>${link}</link>`,
      `<guid isPermaLink="true">${link}</guid>`,
      "<pubDate>Thu, 02 Jul 2026 10:00:00 GMT</pubDate>",
    ]);
    expect(titledRss.html.indexOf("Same-Moment Tiebreak")).toBeLessThan(
      titledRss.html.indexOf("Jerry"),
    );
    expect(titledRss.html.indexOf("Jerry")).toBeLessThan(
      titledRss.html.indexOf("Older News"),
    );

    // Editing a post's slug updates its blind index so the new permalink serves 200 and the old 404s.
    await app.submit(`${ADMIN_NEWS}/${sameMoment.id}/edit`, {
      content: "Tied timestamp post",
      name: "Same-Moment Tiebreak",
      slug: "edited-permalink",
    });
    expect((await visit(`/news/${sameMoment.slug}`)).status).toBe(404);
    const moved = await visit("/news/edited-permalink");
    expect(moved.status).toBe(200);
    expect(moved.html).toContain("Tied timestamp post");

    for (const path of [...headPages, "/news", `/news/${newer.slug}`]) {
      expect((await visit(path)).html).toContain(NEWS_FEED_LINK);
    }

    // Site sub-nav carries both News and Pages links, plus the News page intro editor.
    const adminList = await app.get(ADMIN_NEWS);
    expectIncludesAll(adminList.html, [
      'href="/admin/site/news"',
      'href="/admin/site/pages"',
      'action="/admin/site/news/intro"',
      'name="newsIntroText"',
      "News page intro",
      "data-markdown-preview",
    ]);

    const savedIntro = await followed(
      app,
      await app.submit(
        ADMIN_NEWS,
        { newsIntroText: "# Latest News\n\nRead **all updates**." },
        `${ADMIN_NEWS}/intro`,
      ),
    );
    expectIncludesAll(savedIntro.html, ["News page updated", "Latest News"]);
    expect(await activityLog(app)).toContain("News page updated");

    const listWithIntro = await visit("/news");
    expectIncludesAll(listWithIntro.html, [
      "<h1>Latest News</h1>",
      "<strong>all updates</strong>",
    ]);
    expect(listWithIntro.html).not.toContain("<h1>Acme &amp; Co</h1>");
    expect(listWithIntro.html.indexOf("<h1>Latest News</h1>")).toBeLessThan(
      listWithIntro.html.indexOf('class="card-grid"'),
    );

    // Over-length news intro is rejected and leaves the saved intro intact.
    const tooLongIntro = refusedPage(
      await app.submit(
        ADMIN_NEWS,
        { newsIntroText: "x".repeat(MAX_TEXTAREA_LENGTH + 1) },
        `${ADMIN_NEWS}/intro`,
      ),
    );
    expect(tooLongIntro.html).toContain(
      `News intro must be ${MAX_TEXTAREA_LENGTH} characters or fewer`,
    );
    expect((await visit("/news")).html).toContain("<h1>Latest News</h1>");

    // Clearing the news intro removes the prose block from /news.
    await app.submit(ADMIN_NEWS, { newsIntroText: "" }, `${ADMIN_NEWS}/intro`);
    expect((await visit("/news")).html).not.toContain('<div class="prose">');
  });
});

describeWithEnv(
  "blackbox > news images",
  { db: true, storage: "local" },
  () => {
    it("links images in chosen order, renders card thumb, single/multi gallery, and img#id references", async () => {
      const { api, app } = await openShop();

      const firstImg = await uploadImage(
        api,
        PREVIEW_IMAGES[0].body.name,
        PREVIEW_IMAGES[0].body,
      );
      const secondImg = await uploadImage(api, "Solo Pic", {
        ...PREVIEW_IMAGES[1].body,
        alt_text: "",
        name: "Solo Pic",
      });

      const post = await createNewsPostForm(app, {
        content: `![Hero](img#${firstImg.id})\n\n![Ghost](img#424242)`,
        name: "Pictured Post",
      });
      expect(
        (
          await api.put("/api/admin/settings/appearance", {
            site_footer: `Thanks.![FooterPic](img#${firstImg.id})`,
          })
        ).status,
      ).toBe(200);

      // Attach one image (no alt text -> falls back to name, single full image, no gallery thumbs).
      const singleAttach = await followed(
        app,
        await app.submit(`${ADMIN_NEWS}/${post.id}/images`, {
          imageIds: [String(secondImg.id)],
        }),
      );
      expect(singleAttach.html).toContain("Images updated");
      expect(await activityLog(app)).toContain(
        "Images updated for news 'Pictured Post'",
      );

      const singlePage = await visit(`/news/${post.slug}`);
      expectIncludesAll(singlePage.html, [
        'class="news-gallery-full"',
        secondImg.url,
        'alt="Solo Pic"',
        `src="${firstImg.url}"`,
        'alt="Hero"',
        "<p>Ghost</p>",
        `<img src="${firstImg.url}" alt="FooterPic">`,
      ]);
      expect(singlePage.html).not.toContain("news-gallery-thumb");
      expect(singlePage.html).not.toContain("424242");
      expect(singlePage.html).not.toContain("/image/id/");
      expect(singlePage.html).not.toContain('<img src=""');

      // Attach two images in reverse of upload order -> card uses first linked thumb only; gallery keeps chosen order.
      await app.submit(`${ADMIN_NEWS}/${post.id}/images`, {
        imageIds: [String(secondImg.id), String(firstImg.id)],
      });

      await app.submit(
        ADMIN_NEWS,
        { newsIntroText: `News banner.![NewsBanner](img#${firstImg.id})` },
        `${ADMIN_NEWS}/intro`,
      );

      const listPage = await visit("/news");
      expectIncludesAll(listPage.html, [
        `<img src="${secondImg.thumb_url}" alt="" class="card-image" />`,
        `<img src="${firstImg.url}" alt="NewsBanner">`,
        `<img src="${firstImg.url}" alt="FooterPic">`,
      ]);
      expect(listPage.html).not.toContain("img#");
      expect(listPage.html).not.toContain(firstImg.thumb_url);

      const galleryPage = await visit(`/news/${post.slug}`);
      expectIncludesAll(galleryPage.html, [
        'id="news-gallery-0" name="news-gallery"',
        'id="news-gallery-1" name="news-gallery"',
        secondImg.url,
        secondImg.thumb_url,
        firstImg.url,
        firstImg.thumb_url,
        '<label class="news-gallery-thumb" for="news-gallery-0">',
        '<label class="news-gallery-thumb" for="news-gallery-1">',
      ]);
      expect(galleryPage.html.indexOf(secondImg.thumb_url)).toBeLessThan(
        galleryPage.html.indexOf(firstImg.thumb_url),
      );
      expect(galleryPage.html.match(/checked/g)).toHaveLength(1);
      expect(galleryPage.html.indexOf("checked")).toBeLessThan(
        galleryPage.html.indexOf('id="news-gallery-1"'),
      );

      // Posting images to a missing post id answers 404.
      const imgForm = await app.get(`${ADMIN_NEWS}/${post.id}/images`);
      const missingImgPost = await app.postRaw(`${ADMIN_NEWS}/9999/images`, {
        csrfToken: boxText(imgForm.html, "csrfToken"),
        imageIds: "1",
      });
      expect(missingImgPost.status).toBe(404);
    });
  },
);
