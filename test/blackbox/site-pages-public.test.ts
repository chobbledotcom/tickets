/**
 * Public `/page/:slug` surface: SEO metadata, `x-robots-tag` for visible vs
 * hidden pages, shared slug namespace, markdown `img#id` and multi-image
 * galleries, item liveness across listing/group/package states, and multi-level
 * desktop/mobile public navigation.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { PREVIEW_IMAGES } from "#scripts/preview/fixtures.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  addGroup,
  addListing,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import { formToken } from "#test/blackbox/settings.ts";
import {
  ADMIN_SITE_PAGES,
  addSitePageApi,
} from "#test/blackbox/site-pages-support.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { withSetting } from "#test-utils/settings.ts";

const ImageAnswer = v.object({
  image: v.object({
    id: v.number(),
    thumb_url: v.string(),
    url: v.string(),
  }),
});

const visit = (path: string) => createApp(inProcess).get(path);

describeWithEnv(
  "blackbox > public site pages",
  { db: true, storage: "local" },
  () => {
    it("renders SEO, robots headers, images, and shared slug namespace rules", async () => {
      const app = await loggedInWithFeatures();
      const api = await openApi(app);

      // Unknown slug 404s; listing slug cannot be claimed by a page and 404s under /page/.
      expect((await visit("/page/no-such-page")).status).toBe(404);
      const listing = await addListing(api, {
        max_attendees: 10,
        name: "Ticketed Show",
      });
      expect(
        (
          await api.post("/api/admin/site-pages", {
            name: "Clash",
            slug: listing.slug,
          })
        ).status,
      ).toBe(400);
      expect((await visit(`/page/${listing.slug}`)).status).toBe(404);

      // Upload two images (one with alt text, one without) for markdown + gallery.
      const firstImg = v.parse(
        ImageAnswer,
        (
          await api.post("/api/admin/images", {
            ...PREVIEW_IMAGES[0].body,
            alt_text: "First alt",
          })
        ).body,
      ).image;
      const secondImg = v.parse(
        ImageAnswer,
        (
          await api.post("/api/admin/images", {
            ...PREVIEW_IMAGES[1].body,
            alt_text: "",
            name: "Second Pic",
          })
        ).body,
      ).image;

      const custom = await addSitePageApi(api, {
        content: `Hello **world**.\n\n![TrailMap](img#${firstImg.id})`,
        meta_description: 'We sell "things" & fun',
        meta_title: "About | Acme",
        name: "About Us",
        slug: "about",
      });
      await app.submit(`${ADMIN_SITE_PAGES}/${custom.id}/images`, {
        imageIds: [String(firstImg.id), String(secondImg.id)],
      });

      const customPage = await visit("/page/about");
      expect(customPage.status).toBe(200);
      expect(customPage.headers.get("x-robots-tag")).toBe("index, follow");
      expectIncludesAll(customPage.html, [
        "<h1>About Us</h1>",
        "<strong>world</strong>",
        "<title>About | Acme</title>",
        '<meta name="description" content="We sell &quot;things&quot; &amp; fun" />',
        `<img src="${firstImg.url}" alt="TrailMap">`,
        'class="news-gallery"',
        'alt="First alt"',
        '<label class="news-gallery-thumb" for="news-gallery-0">',
        '<label class="news-gallery-thumb" for="news-gallery-1">',
      ]);
      for (const absent of [
        "img#",
        'class="page-items"',
        'class="admin-subnav"',
        'aria-label="Page About Us"',
        'href="/admin/login"',
      ]) {
        expect(customPage.html).not.toContain(absent);
      }

      // Fallback title with websiteTitle, no meta/gallery, and hidden page sets noindex + leaves nav.
      await app.submit("/admin/site", { websiteTitle: "Acme Site" });
      await addSitePageApi(api, {
        hidden: true,
        name: "Secret Page",
        slug: "secret",
      });
      const secret = await visit("/page/secret");
      expect(secret.status).toBe(200);
      expect(secret.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(secret.html).toContain("<title>Secret Page - Acme Site</title>");
      expect(secret.html).not.toContain('name="description"');
      expect(secret.html).not.toContain("news-gallery");
      expect((await visit("/")).html).not.toContain('href="/page/secret"');
    });

    it("resolves live vs dead page items across listings, groups, packages, and empty shops", async () => {
      const app = await loggedInWithFeatures();
      const api = await openApi(app);
      const csrfToken = await formToken(app);

      // Edge case: page whose only item is a member-less group while zero listings exist.
      const emptyPage = await addSitePageApi(api, {
        name: "Empty Shop",
        slug: "empty-shop",
      });
      const emptyGroupId = await addGroup(api, "Empty Group");
      await app.postRaw(`${ADMIN_SITE_PAGES}/${emptyPage.id}/items`, {
        csrfToken,
        itemId: String(emptyGroupId),
        itemType: "group",
      });
      const emptyShopHtml = (await visit("/page/empty-shop")).html;
      expectIncludesAll(emptyShopHtml, [
        'class="page-items"',
        "<span>Empty Group</span>",
      ]);
      expect(emptyShopHtml).not.toContain("/ticket/");

      // Build all live & dead targets on one showcase page.
      const showcase = await addSitePageApi(api, {
        name: "Showcase",
        slug: "showcase",
      });
      const itemsUrl = `${ADMIN_SITE_PAGES}/${showcase.id}/items`;

      const standalone = await addListing(api, {
        max_attendees: 10,
        name: "Live Solo",
      });
      const activeChild = await addListing(api, {
        max_attendees: 10,
        name: "Active Child",
      });
      const liveParent = await addListing(api, {
        child_listing_ids: [activeChild.id],
        max_attendees: 10,
        name: "Live Parent",
      });
      const starvedChild = await addListing(api, {
        max_attendees: 10,
        name: "Dead Child",
      });
      const starvedParent = await addListing(api, {
        child_listing_ids: [starvedChild.id],
        max_attendees: 10,
        name: "Starved Parent",
      });
      const inactive = await addListing(api, {
        max_attendees: 10,
        name: "Inactive Listing",
      });
      const renewalTier = await addListing(api, {
        max_attendees: 10,
        name: "Turned Tier",
      });
      const becomesChild = await addListing(api, {
        max_attendees: 10,
        name: "Becomes Child",
      });

      const liveGroupId = await addGroup(api, "Live Group");
      await addListing(api, {
        group_ids: [liveGroupId],
        max_attendees: 10,
        name: "Group Live Member",
      });
      // Non-standalone child created AFTER bookable member in same group (mixed-group liveness fold).
      const groupDeadChild = await addListing(api, {
        group_ids: [liveGroupId],
        max_attendees: 10,
        name: "Group Dead Child",
      });
      const wrapperParent = await addListing(api, {
        child_listing_ids: [groupDeadChild.id],
        max_attendees: 10,
        name: "Wrapper Parent",
      });

      // Concealing package member stays linked when added directly as a listing item.
      const pkgRes = await api.post("/api/admin/groups", {
        hide_package_listings: true,
        is_package: true,
        max_attendees: 10,
        name: "Complete Package",
      });
      expect(pkgRes.status).toBe(201);
      const completePkgId = (pkgRes.body as { group: { id: number } }).group.id;
      const pkgMember = await addListing(api, {
        group_ids: [completePkgId],
        max_attendees: 10,
        name: "Hidden Pkg Member",
      });

      // Incomplete package (1 live + 1 inactive) renders dead.
      const incPkgRes = await api.post("/api/admin/groups", {
        is_package: true,
        max_attendees: 10,
        name: "Broken Package",
      });
      expect(incPkgRes.status).toBe(201);
      const brokenPkgId = (incPkgRes.body as { group: { id: number } }).group
        .id;
      await addListing(api, {
        group_ids: [brokenPkgId],
        max_attendees: 10,
        name: "Pkg Alive",
      });
      const pkgDead = await addListing(api, {
        group_ids: [brokenPkgId],
        max_attendees: 10,
        name: "Pkg Dead",
      });

      // Attach targets while still offerable, then flip dead states.
      for (const [itemType, itemId] of [
        ["listing", standalone.id],
        ["listing", liveParent.id],
        ["listing", starvedParent.id],
        ["listing", inactive.id],
        ["listing", renewalTier.id],
        ["listing", becomesChild.id],
        ["listing", pkgMember.id],
        ["group", liveGroupId],
        ["group", emptyGroupId],
        ["group", brokenPkgId],
      ] as const) {
        await app.postRaw(itemsUrl, {
          csrfToken,
          itemId: String(itemId),
          itemType,
        });
      }
      // Flip dead states after linking.
      await api.put(`/api/admin/listings/${wrapperParent.id}`, {
        child_listing_ids: [groupDeadChild.id, becomesChild.id],
      });
      await api.post(`/api/admin/listings/${starvedChild.id}/deactivate`, {});
      await api.post(`/api/admin/listings/${inactive.id}/deactivate`, {});
      await api.post(`/api/admin/listings/${pkgDead.id}/deactivate`, {});
      {
        using _builder = withEnv({ CAN_BUILD_SITES: "true" });
        expect(
          (
            await api.put(`/api/admin/listings/${renewalTier.id}`, {
              hidden: true,
              months_per_unit: 1,
              purchase_only: true,
            })
          ).status,
        ).toBe(200);
      }

      const html = (await visit("/page/showcase")).html;
      // Live items render as /ticket/ links.
      const liveGroupRow = (await api.get(`/api/admin/groups/${liveGroupId}`))
        .body as { group: { slug: string } };
      expectIncludesAll(html, [
        `href="/ticket/${standalone.slug}"`,
        `href="/ticket/${liveParent.slug}"`,
        `href="/ticket/${pkgMember.slug}"`,
        `href="/ticket/${liveGroupRow.group.slug}"`,
        "Live Group",
      ]);

      // Dead items render as plain <span> without /ticket/ links.
      for (const [name, slug] of [
        ["Starved Parent", starvedParent.slug],
        ["Inactive Listing", inactive.slug],
        ["Turned Tier", renewalTier.slug],
        ["Becomes Child", becomesChild.slug],
      ] as const) {
        expect(html).toContain(`<span>${name}</span>`);
        expect(html).not.toContain(`href="/ticket/${slug}"`);
      }
      expectIncludesAll(html, [
        "<span>Empty Group</span>",
        "<span>Broken Package</span>",
      ]);
      const brokenPkgRow = (await api.get(`/api/admin/groups/${brokenPkgId}`))
        .body as { group: { slug: string } };
      expect(html).not.toContain(`href="/ticket/${brokenPkgRow.group.slug}"`);
    });

    it("renders public nav flags, root ordering, and nested desktop/mobile menus", async () => {
      const app = await loggedInWithFeatures();
      const api = await openApi(app);

      const services = await addSitePageApi(api, {
        name: "Services",
        slug: "services",
      });
      const secondRoot = await addSitePageApi(api, {
        name: "Pricing",
        slug: "pricing",
      });
      const gardening = await addSitePageApi(api, {
        name: "Gardening",
        slug: "gardening",
      });
      const cleaning = await addSitePageApi(api, {
        name: "Cleaning",
        slug: "cleaning",
      });
      const windows = await addSitePageApi(api, {
        name: "Windows",
        slug: "windows",
      });
      await api.put(`/api/admin/site-pages/${gardening.id}`, {
        parent: services.id,
      });
      await api.put(`/api/admin/site-pages/${cleaning.id}`, {
        parent: services.id,
      });
      await api.put(`/api/admin/site-pages/${windows.id}`, {
        parent: cleaning.id,
      });

      // Nav flags: contact off + unset contact/terms/order -> none shown; setting contact text adds /contact.
      await withSetting({ contact_form_enabled: false }, async () => {
        const homeOff = (await visit("/")).html;
        expect(homeOff).toContain('class="admin-nav-group"');
        expect(homeOff).not.toContain('id="main-nav"');
        for (const absent of [
          'href="/contact"',
          'href="/terms"',
          'href="/order"',
        ]) {
          expect(homeOff).not.toContain(absent);
        }
        await withSetting({ contact_page_text: "Write to us" }, async () => {
          const homeOn = (await visit("/")).html;
          const desktop = homeOn.slice(0, homeOn.indexOf("admin-nav--mobile"));
          expect(desktop).toContain('href="/contact"');
          expect(desktop.indexOf('href="/listings"')).toBeLessThan(
            desktop.indexOf('href="/page/services"'),
          );
          expect(desktop.indexOf('href="/page/services"')).toBeLessThan(
            desktop.indexOf(`href="/page/${secondRoot.slug}"`),
          );
          expect(
            desktop.indexOf(`href="/page/${secondRoot.slug}"`),
          ).toBeLessThan(desktop.indexOf('href="/contact"'));
        });
      });

      // Fixed /listings has root links and no subnav; /order (when enabled) also shows root links.
      const listingsHtml = (await visit("/listings")).html;
      expect(listingsHtml).toContain('href="/page/services"');
      expect(listingsHtml).not.toContain('class="admin-subnav"');
      expect(listingsHtml).not.toContain('aria-label="Page ');

      await withSetting({ order_enabled: true }, async () => {
        expect((await visit("/order")).html).toContain('href="/page/services"');
      });

      // Nested active chain: services -> cleaning -> windows, with sibling gardening inactive.
      const cleaningHtml = (await visit("/page/cleaning")).html;
      expectIncludesAll(cleaningHtml, [
        'class="admin-subnav"',
        '<a class="active" href="/page/services">Services</a>',
        '<a class="active" href="/page/cleaning">Cleaning</a>',
        '<a href="/page/gardening">Gardening</a>',
        'href="/page/windows"',
        'aria-label="Site menu"',
        'aria-label="Services"',
        'aria-label="Cleaning"',
      ]);
      expect(cleaningHtml).not.toContain('aria-label="Gardening"');
    });
  },
);
