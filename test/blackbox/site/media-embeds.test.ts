/**
 * Black-box tests for `[embed:<url>:<aspectRatio>]` shortcodes on public site
 * pages, dynamic CSP `frame-src` headers, and admin markdown preview.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import { formToken } from "#test/blackbox/settings.ts";
import { addSitePageApi } from "#test/blackbox/site/pages-support.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const visit = (path: string) => createApp(inProcess).get(path);

describeWithEnv("blackbox > media embed shortcodes", { db: true }, () => {
  it("renders media embeds with CSP frame-src on public pages and preview, never in descriptions or footers", async () => {
    const { api, app } = await openShop();
    const youtubeUrl = "https://www.youtube.com/embed/dQw4w9WgXcQ";
    const vimeoUrl = "https://player.vimeo.com/video/123456";

    await addSitePageApi(api, {
      content: `Watch:\n\n[embed:${youtubeUrl}:16/9]\n\nAnd:\n\n[embed:${vimeoUrl}:4/3]`,
      name: "Media Showcase",
      slug: "media-showcase",
    });
    await addSitePageApi(api, {
      content: "Plain page without embeds.",
      name: "Plain Page",
      slug: "plain-page",
    });

    const showcase = await visit("/page/media-showcase");
    expect(showcase.status).toBe(200);
    expect(showcase.html).toContain(
      `<div class="media-embed" data-aspect-ratio="16/9" data-media-embed><iframe`,
    );
    expect(showcase.html).toContain(`src="${youtubeUrl}"`);
    expect(showcase.html).toContain(`src="${vimeoUrl}"`);
    const showcaseCsp = showcase.headers.get("content-security-policy") ?? "";
    expect(showcaseCsp).toContain(
      "frame-src 'self' https://www.youtube.com https://player.vimeo.com",
    );

    // Pages without embeds do not widen CSP frame-src.
    const plain = await visit("/page/plain-page");
    expect(plain.status).toBe(200);
    expect(plain.headers.get("content-security-policy") ?? "").not.toContain(
      "https://www.youtube.com",
    );

    // Admin pages include the picker template and allow HTTPS preview frames.
    const adminSite = await app.get("/admin/site");
    expect(adminSite.html).toContain('id="md-media-embed-picker"');
    expect(adminSite.headers.get("content-security-policy") ?? "").toContain(
      "frame-src 'self' https:",
    );
    const preview = await app.postRaw("/admin/markdown-preview", {
      content: `[embed:${youtubeUrl}:16/9]`,
      csrfToken: await formToken(app, "/admin/site"),
    });
    expect(preview.status).toBe(200);
    expect(preview.html).toContain(`src="${youtubeUrl}"`);

    // Listing descriptions never expand media embeds.
    const listing = await addListing(api, {
      description: `[embed:${youtubeUrl}:16/9]`,
      max_attendees: 10,
      name: "Concert",
    });
    const ticket = await visit(`/ticket/${listing.slug}`);
    expect(ticket.status).toBe(200);
    expect(ticket.html).not.toContain("data-media-embed");
    expect(ticket.html).toContain(`[embed:${youtubeUrl}:16/9]`);
  });
});
