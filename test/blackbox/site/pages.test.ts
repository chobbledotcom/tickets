/**
 * Admin site pages HTML surface: empty state, create/edit/delete lifecycle,
 * validation, hidden-flag round-trip, and nested table rendering.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { expectRefusedForm } from "#test/blackbox/record-pages.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import {
  activityLog,
  boxText,
  boxTicked,
  followed,
  redirectOf,
} from "#test/blackbox/settings.ts";
import {
  ADMIN_SITE_PAGES,
  addSitePageApi,
  createSitePageForm,
} from "#test/blackbox/site/pages-support.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("blackbox > admin site pages", { db: true }, () => {
  it("runs HTML create, edit, hidden toggle, validation, and delete promotion", async () => {
    const { api, app } = await openShop();

    // Empty list and create form contract (no public link on new page).
    const empty = await app.get(ADMIN_SITE_PAGES);
    expect(empty.status).toBe(200);
    expectIncludesAll(empty.html, [
      'href="/admin/site/pages/new"',
      "Add Page",
      "<em>No pages yet.</em>",
    ]);
    for (const absent of ["Top-level pages", "Nested pages", "<table"]) {
      expect(empty.html).not.toContain(absent);
    }

    const newPage = await app.get(`${ADMIN_SITE_PAGES}/new`);
    expect(newPage.status).toBe(200);
    expectIncludesAll(newPage.html, [
      `action="${ADMIN_SITE_PAGES}"`,
      "Create Page",
      "data-markdown-preview",
      'name="name"',
      'name="slug"',
      'name="metaTitle"',
      'name="metaDescription"',
      'name="hidden"',
      'name="content"',
    ]);
    expect(newPage.html).not.toContain("Public link");
    expect(newPage.html).not.toContain('href="/page/');

    // Create refusals (missing, omitted, reserved, over-cap name/slug) redirect to /new and write nothing.
    const noSlugSent = await app.postRaw(ADMIN_SITE_PAGES, {
      csrfToken: boxText(newPage.html, "csrfToken"),
      name: "No Slug",
    });
    expect(redirectOf(noSlugSent)).toContain(`${ADMIN_SITE_PAGES}/new?`);
    expect((await followed(app, noSlugSent)).html).toContain(
      "Slug is required",
    );
    for (const [fields, error] of [
      [
        { name: "Contact", slug: "contact" },
        "That slug is reserved — please choose another.",
      ],
      [
        { name: "n".repeat(251), slug: "long-name" },
        "Page Name must be 250 characters or fewer",
      ],
      [
        { name: "Long Slug", slug: "a".repeat(251) },
        "Slug must be 250 characters or fewer",
      ],
    ] as const) {
      const sent = await app.submit(
        `${ADMIN_SITE_PAGES}/new`,
        fields,
        ADMIN_SITE_PAGES,
      );
      expect(redirectOf(sent)).toContain(`${ADMIN_SITE_PAGES}/new?`);
      expect((await followed(app, sent)).html).toContain(error);
    }
    expect((await app.get(ADMIN_SITE_PAGES)).html).toContain(
      '<div class="prose"><p><em>No pages yet.</em></p></div>',
    );

    // Create happy path -> Edit tab with all links, active nav, and no storage tab.
    const { id, landed } = await createSitePageForm(app, {
      content: "Welcome **all**.",
      metaDescription: "About details",
      metaTitle: "About | Acme",
      name: "About & Info",
      slug: "about",
    });
    expectIncludesAll(landed.html, [
      "Page created",
      "<h1>About &amp; Info</h1>",
      '<a class="active" href="/admin/site/pages">',
      `action="${ADMIN_SITE_PAGES}/${id}/edit"`,
      `Public link: <a href="/page/about" rel="noopener" target="_blank">/page/about</a>`,
      'class="guide-footer"',
      'href="/admin/guide#public-site"',
      'class="entity-tabs"',
      `href="${ADMIN_SITE_PAGES}/${id}/edit"`,
      `href="${ADMIN_SITE_PAGES}/${id}/items"`,
      "Items",
      `href="${ADMIN_SITE_PAGES}/${id}/actions"`,
      "Actions",
      "Save Changes",
    ]);
    expect(landed.html).not.toContain(`${ADMIN_SITE_PAGES}/${id}/images`);
    expect(landed.html).not.toContain("Add to this page");
    expect(boxText(landed.html, "name")).toBe("About & Info");
    expect(boxText(landed.html, "slug")).toBe("about");
    expect(boxText(landed.html, "metaTitle")).toBe("About | Acme");
    expect(boxText(landed.html, "metaDescription")).toBe("About details");
    expect(boxText(landed.html, "content")).toBe("Welcome **all**.");
    expect(boxTicked(landed.html, "hidden")).toBe(false);

    // Duplicate slug on create (both page-owned and listing-owned) redirects to /new and stores nothing.
    const slugOwner = await addListing(api, {
      max_attendees: 5,
      name: "Owned By Listing",
    });
    for (const clashSlug of ["about", slugOwner.slug]) {
      const dupSent = await app.submit(
        `${ADMIN_SITE_PAGES}/new`,
        { name: "Clash Page", slug: clashSlug },
        ADMIN_SITE_PAGES,
      );
      expect(redirectOf(dupSent)).toContain(`${ADMIN_SITE_PAGES}/new?`);
      expect((await followed(app, dupSent)).html).toContain(
        "That slug is already in use by a listing, group, or page.",
      );
    }
    expect((await app.get(ADMIN_SITE_PAGES)).html).not.toContain("Clash Page");

    const bare = await app.get(`${ADMIN_SITE_PAGES}/${id}`);
    expect(bare.status).toBe(200);
    expect(boxText(bare.html, "slug")).toBe("about");
    expect((await app.get(`${ADMIN_SITE_PAGES}/9999/edit`)).status).toBe(404);
    const csrfToken = boxText(bare.html, "csrfToken");
    expect(
      (
        await app.postRaw(`${ADMIN_SITE_PAGES}/9999/edit`, {
          csrfToken,
          name: "Ghost",
          slug: "ghost",
        })
      ).status,
    ).toBe(404);

    // Update all fields, move slug (verify blind index over public HTTP), and toggle hidden both ways.
    const edited = await followed(
      app,
      await app.submit(`${ADMIN_SITE_PAGES}/${id}/edit`, {
        content: "Updated body",
        hidden: "1",
        metaDescription: "New desc",
        metaTitle: "New title",
        name: "About Us",
        slug: "about-us",
      }),
    );
    expectIncludesAll(edited.html, ["Page updated", 'href="/page/about-us"']);
    expect([
      boxText(edited.html, "name"),
      boxText(edited.html, "slug"),
      boxText(edited.html, "metaTitle"),
      boxText(edited.html, "metaDescription"),
      boxText(edited.html, "content"),
      boxTicked(edited.html, "hidden"),
    ]).toEqual([
      "About Us",
      "about-us",
      "New title",
      "New desc",
      "Updated body",
      true,
    ]);
    const visitor = createApp(inProcess);
    expect((await visitor.get("/page/about")).status).toBe(404);
    expect((await visitor.get("/page/about-us")).status).toBe(200);

    const unhidden = await followed(
      app,
      await app.submit(`${ADMIN_SITE_PAGES}/${id}/edit`, { hidden: null }),
    );
    expect(unhidden.html).toContain("Page updated");
    expect(boxTicked(unhidden.html, "hidden")).toBe(false);

    // Update refusals keep all submitted values and leave stored page unchanged.
    const taken = await addSitePageApi(api, { name: "Taken", slug: "taken" });
    const draft = {
      content: "Keep me",
      metaDescription: "Keep desc",
      metaTitle: "Keep title",
      name: "Draft Name",
    };
    await expectRefusedForm(
      app,
      `${ADMIN_SITE_PAGES}/${id}/edit`,
      { ...draft, slug: taken.slug },
      "already in use by a listing, group, or page",
    );
    await expectRefusedForm(
      app,
      `${ADMIN_SITE_PAGES}/${id}/edit`,
      { ...draft, slug: "contact" },
      "reserved",
    );
    await expectRefusedForm(
      app,
      `${ADMIN_SITE_PAGES}/${id}/edit`,
      { name: "", slug: "changed" },
      "Page Name is required",
    );
    const unchanged = await app.get(`${ADMIN_SITE_PAGES}/${id}/edit`);
    expect([
      boxText(unchanged.html, "name"),
      boxText(unchanged.html, "slug"),
      boxText(unchanged.html, "metaTitle"),
      boxText(unchanged.html, "metaDescription"),
      boxText(unchanged.html, "content"),
    ]).toEqual([
      "About Us",
      "about-us",
      "New title",
      "New desc",
      "Updated body",
    ]);

    // Nest `taken` under `id`, check Actions tab -> delete page -> exact confirm promotes child.
    expect(
      (await api.put(`/api/admin/site-pages/${taken.id}`, { parent: id }))
        .status,
    ).toBe(200);
    const actions = await app.get(`${ADMIN_SITE_PAGES}/${id}/actions`);
    expect(actions.status).toBe(200);
    expect(actions.html).toContain(`href="${ADMIN_SITE_PAGES}/${id}/delete"`);

    const delPage = await app.get(`${ADMIN_SITE_PAGES}/${id}/delete`);
    expectIncludesAll(delPage.html, [
      `action="${ADMIN_SITE_PAGES}/${id}/delete"`,
      "Delete Page",
      "Type the page name &quot;About Us&quot; to confirm deletion. Its sub-pages become top-level pages.",
      'placeholder="About Us"',
    ]);

    const deleted = await followed(
      app,
      await app.submit(`${ADMIN_SITE_PAGES}/${id}/delete`, {
        confirmIdentifier: "About Us",
      }),
    );
    expectIncludesAll(deleted.html, [
      "Page deleted",
      "<h2>Top-level pages</h2>",
    ]);
    expect(deleted.html).not.toContain("<h2>Nested pages</h2>");
    expect(deleted.html).toContain(
      `href="${ADMIN_SITE_PAGES}/${taken.id}/edit"`,
    );
    expect((await app.get(`${ADMIN_SITE_PAGES}/${id}/edit`)).status).toBe(404);

    expectIncludesAll(await activityLog(app), [
      "Page 'About &amp; Info' created",
      "Page 'About Us' updated",
      "Page 'About Us' deleted",
    ]);
  });

  it("renders root-only vs nested tables and hidden-on-create round-trip", async () => {
    const { api, app } = await openShop();

    const r1 = await addSitePageApi(api, { name: "First", slug: "first" });
    await addSitePageApi(api, { name: "Second", slug: "second" });

    // Root-only list omits Nested pages and renders columns and links.
    const rootOnly = await app.get(ADMIN_SITE_PAGES);
    expectIncludesAll(rootOnly.html, [
      "<h2>Top-level pages</h2>",
      "<th>Name</th><th>Slug</th><th></th>",
      `<a href="${ADMIN_SITE_PAGES}/${r1.id}/edit">First</a>`,
      "<code>/page/first</code>",
      `href="${ADMIN_SITE_PAGES}/${r1.id}/delete"`,
    ]);
    expect(rootOnly.html).not.toContain("No pages yet.");
    expect(rootOnly.html).not.toContain("Nested pages");

    // Create with hidden ticked via HTML form stores hidden: true.
    const hiddenCreated = await createSitePageForm(app, {
      hidden: "1",
      name: "Sub",
      slug: "sub",
    });
    expect(boxTicked(hiddenCreated.landed.html, "hidden")).toBe(true);

    // Nest `Sub` under `r1` -> Nested pages section renders with parent name and delete link.
    expect(
      (
        await api.put(`/api/admin/site-pages/${hiddenCreated.id}`, {
          parent: r1.id,
        })
      ).status,
    ).toBe(200);
    const withNested = await app.get(ADMIN_SITE_PAGES);
    expectIncludesAll(withNested.html, [
      "<h2>Nested pages</h2>",
      "<th>Name</th><th>Under</th><th></th>",
      `<a href="${ADMIN_SITE_PAGES}/${hiddenCreated.id}/edit">Sub</a></td><td>First</td>`,
      `href="${ADMIN_SITE_PAGES}/${hiddenCreated.id}/delete"`,
    ]);
  });
});
