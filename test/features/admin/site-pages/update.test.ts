import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { hmacHash } from "#crypto/hashing.ts";
import { records } from "#db/record-table.ts";
import { getSitePageBySlugIndex } from "#db/site-pages.ts";
import { wasActivityLogged } from "#test-utils/activity-log.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
  expectRedirect,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { BASE, create, findPage } from "./helpers.ts";

describeWithEnv("server (admin site pages)", { db: true }, () => {
  describe("edit + update", () => {
    it("GET edit 404s for a missing page", async () => {
      expect((await adminGet(`${BASE}/9999/edit`)).status).toBe(404);
    });

    it("the edit tab renders the form, editable slug, public link, and tab strip", async () => {
      await create("editme");
      const page = await findPage("editme");
      const html = await expectHtmlResponse(
        await adminGet(`${BASE}/${page.id}/edit`),
        200,
      );
      // The page's own name is the heading; the form carries the editable slug.
      expectIncludesAll(html, [
        `<h1>${page.name}</h1>`,
        'name="slug"',
        `value="${page.slug}"`,
        // The public link sits under the slug field, opening in a new tab.
        `Public link: <a href="/page/${page.slug}" rel="noopener" target="_blank">/page/${page.slug}</a>`,
        // A guide footer sits at the bottom of the body.
        'class="guide-footer"',
        'href="/admin/guide#public-site"',
        // The tabbed strip carries Edit, Items and Actions (Images hidden while
        // storage is off). The item manager lives on the Items tab, not here.
        'class="entity-tabs"',
        `href="${BASE}/${page.id}/items"`,
        `href="${BASE}/${page.id}/actions"`,
      ]);
      assert(!html.includes("Add to this page"));
    });

    it("the items tab renders the add-item manager when something can be added", async () => {
      await create("itemtab");
      const page = await findPage("itemtab");
      await createTestListing({ name: "Addable" });
      const html = await expectHtmlResponse(
        await adminGet(`${BASE}/${page.id}/items`),
        200,
      );
      expectIncludesAll(html, ["Add to this page", ">Addable<"]);
    });

    it("the items tab hides the add section (and any 'nothing available') when nothing can be added", async () => {
      await create("emptytab");
      const page = await findPage("emptytab");
      const html = await expectHtmlResponse(
        await adminGet(`${BASE}/${page.id}/items`),
        200,
      );
      // No listings/groups/sub-pages to offer, so the whole add section — and
      // the old confusing "nothing available" line — is gone.
      assert(!html.includes("Add to this page"));
      assert(!html.includes("nothing available"));
      // The page still shows its empty-contents message.
      assertStringIncludes(
        html,
        "This page has no listings, groups, or sub-pages yet.",
      );
    });

    it("a bare /:id lands on the edit tab", async () => {
      await create("bare");
      const page = await findPage("bare");
      const html = await expectHtmlResponse(
        await adminGet(`${BASE}/${page.id}`),
        200,
      );
      expectIncludesAll(html, [`<h1>${page.name}</h1>`, 'name="slug"']);
    });

    it("an image POST with storage disabled bounces to the edit tab, not the hidden images tab", async () => {
      await create("storage-off");
      const page = await findPage("storage-off");
      const { response } = await adminFormPost(`${BASE}/${page.id}/images`, {
        imageIds: "1",
      });
      expectRedirect(response, new RegExp(`^${BASE}/${page.id}/edit`));
      expectFlash(response, "File storage is not configured.", false);
    });

    it("an upload POST with storage disabled bounces to the edit tab too", async () => {
      await create("upload-off");
      const page = await findPage("upload-off");
      const { response } = await adminFormPost(
        `${BASE}/${page.id}/images/upload`,
        { image: "not-a-file" },
      );
      expectRedirect(response, new RegExp(`^${BASE}/${page.id}/edit`));
      expectFlash(response, "File storage is not configured.", false);
    });

    it("updates a page's fields", async () => {
      await create("orig");
      const page = await findPage("orig");
      const { response } = await adminFormPost(`${BASE}/${page.id}/edit`, {
        name: "Renamed",
        slug: "renamed",
      });
      expectRedirect(response);
      expectFlash(response, "Page updated", true);
      expect((await records.site_pages.find(page.id))?.name).toBe("Renamed");
      expect(await wasActivityLogged("Page 'Renamed' updated")).toBe(true);
      // The blind index is recomputed, so the new slug is findable and the
      // old one is freed (both key off slug_index).
      const byNew = await getSitePageBySlugIndex(await hmacHash("renamed"));
      expect(byNew?.id).toBe(page.id);
      const byOld = await getSitePageBySlugIndex(await hmacHash("orig"));
      expect(byOld).toBeNull();
    });

    it("a new page is visible, and the Hidden box marks and unmarks it", async () => {
      // The create form leaves the box unticked: a page exists to be seen
      // until the operator says otherwise.
      await create("visibility");
      const page = await findPage("visibility");
      expect(page.hidden).toBe(false);

      // Ticking the box persists across a reload of the editor, which shows
      // the saved state pre-ticked.
      const { response: hidden } = await adminFormPost(
        `${BASE}/${page.id}/edit`,
        { hidden: "1", name: page.name, slug: page.slug },
      );
      expectRedirect(hidden);
      const stored = await records.site_pages.find(page.id);
      expect(stored?.hidden).toBe(true);
      const editorHtml = await expectHtmlResponse(
        await adminGet(`${BASE}/${page.id}/edit`),
        200,
      );
      expectIncludesAll(editorHtml, ['name="hidden"', 'value="1" checked']);

      // Unticking puts the page back in the menus and the sitemap.
      const { response: shown } = await adminFormPost(
        `${BASE}/${page.id}/edit`,
        { name: page.name, slug: page.slug },
      );
      expectRedirect(shown);
      expect((await records.site_pages.find(page.id))?.hidden).toBe(false);
    });

    /** Post a page edit that the form refuses. The answer is the edit page
     *  again, and the stored slug stays. */
    const refusedEdit = async (
      slug: string,
      fields: Record<string, string>,
    ): Promise<string> => {
      await create(slug);
      const page = await findPage(slug);
      const { response } = await adminFormPost(
        `${BASE}/${page.id}/edit`,
        fields,
      );
      expect(response.status).toBe(400);
      expect((await records.site_pages.find(page.id))?.slug).toBe(slug);
      return response.text();
    };

    it("update rejects a slug taken by another page", async () => {
      await create("keep-a");
      assertStringIncludes(
        await refusedEdit("keep-b", { name: "B", slug: "keep-a" }),
        "already in use by a listing, group, or page",
      );
    });

    it("update rejects a reserved slug", async () => {
      assertStringIncludes(
        await refusedEdit("keep-reserved", {
          name: "Still here",
          slug: "contact",
        }),
        "reserved",
      );
    });

    it("a rejected update keeps every submitted box", async () => {
      const html = await refusedEdit("restore-me", {
        content: "Changed body",
        metaTitle: "Changed title",
        name: "Changed name",
        slug: "contact",
      });
      expectIncludesAll(html, [
        "reserved",
        'value="Changed name"',
        'value="contact"',
        'value="Changed title"',
        "Changed body</textarea>",
      ]);
    });

    it("update rejects a missing name and changes nothing", async () => {
      assertStringIncludes(
        await refusedEdit("unchanged", { name: "", slug: "changed" }),
        "Page Name is required",
      );
      expect(await findPage("unchanged")).toMatchObject({
        name: "Name unchanged",
        slug: "unchanged",
      });
    });

    it("update 404s for a missing page", async () => {
      const { response } = await adminFormPost(`${BASE}/9999/edit`, {
        name: "X",
        slug: "x",
      });
      expect(response.status).toBe(404);
    });
  });
});
