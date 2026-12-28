/**
 * Admin site-pages JSON API (content pages + fixed pages home/contact/terms/
 * listings) and form-to-API storage parity. Role refusals, missing-id 404s,
 * malformed JSON bodies, and wrong delete confirmations are covered across all
 * routes by `admin-api/roles.test.ts`, `admin-api/guards.test.ts`, and
 * `contracts/delete-confirmation.test.ts`.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { UpdateSitePageBodySchema } from "#features/site-pages/api-schema.ts";
import {
  type Api,
  createSessionApi,
  expectApiDeleteOk,
  expectApiError,
  expectJson,
} from "#test/blackbox/api.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { expectRefusedApiWrites } from "#test/blackbox/record-pages.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import {
  activityLog,
  followed,
  formToken,
  openSessionApi,
  redirectOf,
} from "#test/blackbox/settings.ts";
import {
  ADMIN_SITE_PAGES,
  API_SITE_PAGES,
  addSitePageApi,
  SitePageEnvelope,
  SitePageListEnvelope,
} from "#test/blackbox/site/pages-support.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { laggingReplica } from "#test-utils/raw-db.ts";
import { createTestEditorSession } from "#test-utils/session.ts";

const FixedPageEnvelope = v.object({
  page: v.object({ content: v.string(), name: v.string() }),
});

const getPage = async (api: Api, id: number) =>
  expectJson(await api.get(`${API_SITE_PAGES}/${id}`), 200, SitePageEnvelope)
    .page;

const putPage = async (api: Api, id: number, body: Record<string, unknown>) =>
  expectJson(
    await api.put(`${API_SITE_PAGES}/${id}`, body),
    200,
    SitePageEnvelope,
  ).page;

describeWithEnv("blackbox > site pages api", { db: true }, () => {
  it("keeps a recent rename on a partial edit and refuses the old name on delete", async () => {
    const { api } = await openShop();
    const page = await addSitePageApi(api, { name: "Old", slug: "visit" });
    const path = `${API_SITE_PAGES}/${page.id}`;
    using _lag = laggingReplica();
    expect(await getPage(api, page.id)).toEqual(page);
    await putPage(api, page.id, { name: "New" });
    expect(await putPage(api, page.id, { content: "Welcome" })).toEqual({
      ...page,
      content: "Welcome",
      name: "New",
    });
    expectApiError(
      await api.del(path, { confirm_identifier: "Old" }),
      400,
      "Page name does not match. Please provide the exact page name in confirm_identifier.",
    );
    await expectApiDeleteOk(api, path, "New");
  });

  it("supports content-page JSON CRUD, text cleaning, hidden toggle, parent moves, validation, and cookie+CSRF auth", async () => {
    const { api, app } = await openShop();

    // Create full payload (preserving markdown 4-space indent while trimming SEO), minimal defaults, and 250-char slug cap.
    const full = await addSitePageApi(api, {
      content: "\n\n    code block  \n",
      hidden: true,
      meta_description: "  Short  ",
      meta_title: "  Title  ",
      name: "Visit",
      slug: "visit",
    });
    expect(full).toMatchObject({
      content: "    code block",
      hidden: true,
      meta_description: "Short",
      meta_title: "Title",
      name: "Visit",
      parent: null,
      slug: "visit",
    });

    const bare = await addSitePageApi(api, { name: "Bare", slug: "bare" });
    expect(bare).toMatchObject({
      content: "",
      hidden: false,
      meta_description: "",
      meta_title: "",
      name: "Bare",
      parent: null,
      slug: "bare",
    });

    const maxSlug = "a".repeat(250);
    const capped = await addSitePageApi(api, { name: "Cap", slug: maxSlug });
    expect(capped.slug).toBe(maxSlug);

    // GET single strips slug_index and works with cookie+CSRF auth.
    const single = await api.get(`${API_SITE_PAGES}/${full.id}`);
    expect(single.status).toBe(200);
    expect(Object.hasOwn(single.body as { page: object }, "slug_index")).toBe(
      false,
    );
    expect(
      Object.hasOwn((single.body as { page: object }).page, "slug_index"),
    ).toBe(false);

    const sessionApi = await openSessionApi(app);
    expect(await getPage(sessionApi, full.id)).toEqual(full);

    // Partial update preserves hidden: true and untouched fields; full edit updates all fields; clearing writes "".
    expect(await putPage(api, full.id, { content: "New text" })).toEqual({
      ...full,
      content: "New text",
    });

    const renamed = {
      content: "Renamed body",
      hidden: false,
      meta_description: "Renamed summary",
      meta_title: "Renamed title",
      name: "Visit Renamed",
      slug: "visit-us",
    };
    expect(await putPage(api, full.id, renamed)).toMatchObject(renamed);
    expect(await getPage(api, full.id)).toMatchObject(renamed);

    expect(
      await putPage(api, full.id, {
        content: "",
        meta_description: "",
        meta_title: "",
      }),
    ).toMatchObject({
      content: "",
      meta_description: "",
      meta_title: "",
    });
    const visitor = createApp(inProcess);
    expect((await visitor.get("/page/visit")).status).toBe(404);
    expect((await visitor.get("/page/visit-us")).status).toBe(200);

    // Flipping hidden false -> true removes a previously visible page from public nav.
    expect((await visitor.get("/")).html).toContain('href="/page/visit-us"');
    await putPage(api, full.id, { hidden: true });
    expect((await visitor.get("/")).html).not.toContain(
      'href="/page/visit-us"',
    );

    // Nesting, direct re-parenting, no-op re-send, selective edge drop (2 nested pairs), and list ordering.
    const c1 = await addSitePageApi(api, { name: "Child 1", slug: "child-1" });
    const c2 = await addSitePageApi(api, { name: "Child 2", slug: "child-2" });
    const moves: readonly (readonly [number, number | null])[] = [
      [c1.id, full.id],
      [c2.id, full.id],
      [c2.id, bare.id],
      [c2.id, bare.id],
      [c2.id, null],
    ];
    for (const [id, parent] of moves) {
      expect((await putPage(api, id, { parent })).parent).toBe(parent);
    }
    expect((await getPage(api, c1.id)).parent).toBe(full.id);

    // Reorder root `bare` before `full` via HTML and confirm API list order + parent hydration.
    await app.submit(
      ADMIN_SITE_PAGES,
      { anchor: String(full.id) },
      `${ADMIN_SITE_PAGES}/${bare.id}/move-before`,
    );
    const listed = v.parse(
      SitePageListEnvelope,
      (await api.get(API_SITE_PAGES)).body,
    )["site-pages"];
    expect(listed.findIndex((p) => p.id === bare.id)).toBeLessThan(
      listed.findIndex((p) => p.id === full.id),
    );
    expect(listed.find((p) => p.id === c1.id)?.parent).toBe(full.id);
    expect(listed.find((p) => p.id === bare.id)?.parent).toBeNull();

    // Create & update validation, slug collisions, length caps, and parent refusals.
    const listing = await addListing(api, {
      max_attendees: 10,
      name: "Slug Owner",
    });
    await expectRefusedApiWrites(
      api,
      "POST",
      API_SITE_PAGES,
      [
        [{ slug: "x" }, "name is required"],
        [{ name: 42, slug: "x" }, "name must be a string"],
        [{ name: "X" }, "Slug is required"],
        [{ name: "Visit", slug: 7 }, "slug must be a string"],
        [{ hidden: "yes", name: "X", slug: "x" }, "hidden must be a boolean"],
        [
          { name: "Home", slug: "home" },
          "That slug is reserved — please choose another.",
        ],
        [
          { name: "News", slug: "news" },
          "That slug is reserved — please choose another.",
        ],
        [
          { name: "Admin", slug: "admin" },
          "That slug is reserved — please choose another.",
        ],
        [
          { name: "Dup", slug: "bare" },
          "That slug is already in use by a listing, group, or page.",
        ],
        [
          { name: "Clash", slug: listing.slug },
          "That slug is already in use by a listing, group, or page.",
        ],
        [
          { name: "N".repeat(251), slug: "ok-slug" },
          "Page Name must be 250 characters or fewer",
        ],
        [
          { name: "Long", slug: "a".repeat(251) },
          "Slug must be 250 characters or fewer",
        ],
      ],
      API_SITE_PAGES,
    );

    await expectRefusedApiWrites(
      api,
      "PUT",
      `${API_SITE_PAGES}/${full.id}`,
      [
        [{ name: 123 }, "name must be a string"],
        [{ name: "  " }, "name cannot be empty"],
        [{ slug: "" }, "Slug is required"],
        [
          { slug: "bad!!slug" },
          "Slug must be lowercase letters and numbers separated by single hyphens or underscores",
        ],
        [{ content: 5 }, "content must be a string"],
        [
          { slug: "bare" },
          "That slug is already in use by a listing, group, or page.",
        ],
        [
          { slug: listing.slug },
          "That slug is already in use by a listing, group, or page.",
        ],
        [
          { content: "c".repeat(10_241) },
          "Content must be 10240 characters or fewer",
        ],
        [
          { meta_description: "d".repeat(161) },
          "SEO Description must be 160 characters or fewer",
        ],
        [
          { meta_title: "t".repeat(65) },
          "SEO Title must be 64 characters or fewer",
        ],
        [{ parent: full.id }, "That item can't be added to this page."],
        [
          { parent: c1.id, slug: "bare" },
          "That item can't be added to this page.",
        ],
        [
          { parent: 99_999_999, slug: "bare" },
          "That item can't be added to this page.",
        ],
        [{ parent: "1" }, "parent must be a page id or null"],
        [{ parent: 1.5 }, "parent must be a page id or null"],
      ],
      `${API_SITE_PAGES}/${full.id}`,
    );

    // Delete promotes nested child c1 back to top-level and logs activity.
    await expectApiDeleteOk(
      api,
      `${API_SITE_PAGES}/${full.id}`,
      "Visit Renamed",
    );
    expect((await api.get(`${API_SITE_PAGES}/${full.id}`)).status).toBe(404);
    expect((await getPage(api, c1.id)).parent).toBeNull();

    expectIncludesAll(await activityLog(app), [
      "Page 'Visit' created",
      "Page 'Visit Renamed' updated",
      "Page 'Visit Renamed' deleted",
    ]);
  });

  it("supports fixed pages, barred fields, form-to-API parity, listings log, and editor writes", async () => {
    const { api, app } = await openShop();

    // Fixed pages GET/PUT persist, silent {} preserves content, and activity log records updates.
    for (const [slug, text] of [
      ["home", "Welcome **home**"],
      ["contact", "Reach us at hello@example.com"],
      ["terms", "Standard terms"],
    ] as const) {
      const path = `${API_SITE_PAGES}/${slug}`;
      expect(
        expectJson(await api.get(path), 200, FixedPageEnvelope).page.name,
      ).toBe(slug);
      expect(
        expectJson(
          await api.put(path, { content: text }),
          200,
          FixedPageEnvelope,
        ).page,
      ).toEqual({ content: text, name: slug });
      expect(
        expectJson(await api.get(path), 200, FixedPageEnvelope).page,
      ).toEqual({
        content: text,
        name: slug,
      });
    }
    expect(
      expectJson(
        await api.put(`${API_SITE_PAGES}/home`, {}),
        200,
        FixedPageEnvelope,
      ).page.content,
    ).toBe("Welcome **home**");
    expect(
      expectJson(
        await api.get(`${API_SITE_PAGES}/home`),
        200,
        FixedPageEnvelope,
      ).page.content,
    ).toBe("Welcome **home**");

    // Listings fixed-page PUT also logs `"Page 'listings' updated"`.
    expect(
      (await api.put(`${API_SITE_PAGES}/listings`, { listing_mode: "text" }))
        .status,
    ).toBe(200);

    // Fixed pages cannot be created, deleted, or given barred/invalid fields (even alongside valid content).
    expectApiError(
      await api.post(`${API_SITE_PAGES}/home`, { content: "x" }),
      400,
      "fixed pages cannot be created",
    );
    expectApiError(
      await api.del(`${API_SITE_PAGES}/home`, { confirm_identifier: "home" }),
      400,
      "fixed pages cannot be deleted",
    );
    const barredFields = Object.keys(UpdateSitePageBodySchema.entries)
      .filter((key) => key !== "content")
      .map((field): readonly [Record<string, unknown>, string] => [
        { content: "Should not save", [field]: 1 },
        `${field} cannot change on a fixed page`,
      ]);
    await expectRefusedApiWrites(
      api,
      "PUT",
      `${API_SITE_PAGES}/home`,
      [
        ...barredFields,
        [{ content: 5 }, "content must be a string"],
        [
          { content: "x".repeat(10_241) },
          "Content must be 10240 characters or fewer",
        ],
      ],
      `${API_SITE_PAGES}/home`,
    );
    await expectRefusedApiWrites(
      api,
      "PUT",
      `${API_SITE_PAGES}/terms`,
      [
        [
          { content: "New rules", parent: null },
          "parent cannot change on a fixed page",
        ],
      ],
      `${API_SITE_PAGES}/terms`,
    );

    // HTML form <-> API storage parity for home, contact, terms, and over-cap homepageText refusal.
    const homeForm = await followed(
      app,
      await app.submit("/admin/site", { homepageText: "Form Home" }),
    );
    expect(homeForm.html).toContain("Homepage updated");
    expect(
      v.parse(FixedPageEnvelope, (await api.get(`${API_SITE_PAGES}/home`)).body)
        .page.content,
    ).toBe("Form Home");

    const overCapHome = await followed(
      app,
      await app.submit("/admin/site", { homepageText: "x".repeat(10_241) }),
    );
    expect(overCapHome.html).toContain(
      "Homepage text must be 10240 characters or fewer",
    );
    expect(
      v.parse(FixedPageEnvelope, (await api.get(`${API_SITE_PAGES}/home`)).body)
        .page.content,
    ).toBe("Form Home");

    const contactForm = await followed(
      app,
      await app.submit("/admin/site/contact", {
        contactPageText: "Form Contact",
      }),
    );
    expect(contactForm.html).toContain("Contact page updated");
    expect(
      v.parse(
        FixedPageEnvelope,
        (await api.get(`${API_SITE_PAGES}/contact`)).body,
      ).page.content,
    ).toBe("Form Contact");

    const termsSent = await app.submit("/admin/settings/terms", {
      termsAndConditions: "Form Terms",
    });
    const termsLocation = redirectOf(termsSent);
    expect(termsLocation).toContain("/admin/settings/terms?");
    expect(termsLocation).toContain("form=settings-terms#settings-terms");
    expect((await followed(app, termsSent)).html).toContain(
      "Terms and conditions updated",
    );
    expect(
      v.parse(
        FixedPageEnvelope,
        (await api.get(`${API_SITE_PAGES}/terms`)).body,
      ).page.content,
    ).toBe("Form Terms");

    // Editor happy-path writes across both API and HTML surfaces.
    const { cookie: editorCookie } = await createTestEditorSession();
    const editorApp = createApp(inProcess, editorCookie);
    const editorApi = createSessionApi(
      inProcess,
      editorCookie,
      await formToken(app),
    );
    expect(
      (
        await editorApi.post(API_SITE_PAGES, {
          name: "Editor API Page",
          slug: "editor-api",
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await editorApp.submit(
          `${ADMIN_SITE_PAGES}/new`,
          { name: "Editor Form Page", slug: "editor-form" },
          ADMIN_SITE_PAGES,
        )
      ).status,
    ).toBe(302);
    expect((await editorApi.get(`${API_SITE_PAGES}/home`)).status).toBe(200);
    const editorHome = await editorApi.put(`${API_SITE_PAGES}/home`, {
      content: "Editor Home",
    });
    expect(editorHome.status).toBe(200);
    expect(v.parse(FixedPageEnvelope, editorHome.body).page.content).toBe(
      "Editor Home",
    );
    expect(
      v.parse(FixedPageEnvelope, (await api.get(`${API_SITE_PAGES}/home`)).body)
        .page.content,
    ).toBe("Editor Home");

    expectIncludesAll(await activityLog(app), [
      "Page 'home' updated",
      "Page 'contact' updated",
      "Page 'terms' updated",
      "Page 'listings' updated",
    ]);
  });
});
