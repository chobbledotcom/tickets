/**
 * Admin news posts under Site -> News: list, create, edit, slug checks,
 * storage-off fallback, and typed-name delete confirmation.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { requireValue } from "#shared/required-value.ts";
import {
  ADMIN_NEWS,
  createNewsPostForm,
  postRawForm,
} from "#test/blackbox/news-support.ts";
import {
  activityLog,
  boxText,
  followed,
  loggedIn,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("blackbox > admin news", { db: true }, () => {
  it("runs admin news CRUD, validation, slug normalization, storage-off fallback, and delete confirmation", async () => {
    const app = await loggedIn();

    // Empty list and create form contract (no editable slug on create).
    const empty = await app.get(ADMIN_NEWS);
    expect(empty.status).toBe(200);
    expectIncludesAll(empty.html, [
      'href="/admin/site/news/new"',
      "Add News Post",
      "<em>No news posts yet.</em>",
    ]);
    expect(empty.html).not.toContain("<table");

    const newPage = await app.get(`${ADMIN_NEWS}/new`);
    expect(newPage.status).toBe(200);
    expectIncludesAll(newPage.html, [
      'action="/admin/site/news"',
      "Create News Post",
      "/icons.svg#plus",
      "data-markdown-preview",
      'maxlength="250" name="name"',
      'maxlength="64" name="metaTitle"',
      'maxlength="160" name="metaDescription"',
      '<textarea maxlength="500" name="snippet"></textarea>',
      "Short plain-text summary shown on the news list and in the RSS feed (max 500 characters).",
      'name="content"',
    ]);
    expect(newPage.html).not.toContain('name="slug"');
    expect(newPage.html).not.toContain("/news/");

    // Rejected create bounces back to the create form with an error flash.
    const badCreate = await followed(
      app,
      await app.submit(`${ADMIN_NEWS}/new`, { name: "" }, ADMIN_NEWS),
    );
    expect(badCreate.html).toContain("Post Name is required");

    // Create a post with all fields at a pinned instant; auto-generates yyyy-MM-dd-name slug.
    using time = new FakeTime("2026-07-06T03:04:00.000Z");
    const first = await createNewsPostForm(app, {
      content: "Full **launch** details & more.",
      metaDescription: "Launch details & dates",
      metaTitle: "Launch <News>",
      name: "Launch & Learn",
      snippet: "Doors open at ten.",
    });
    expect(first.slug).toBe("2026-07-06-launch-learn");
    expectIncludesAll(first.landed.html, [
      "News post created",
      "<h1>Launch &amp; Learn</h1>",
      `action="${ADMIN_NEWS}/${first.id}/edit"`,
      `<a aria-current="page" class="active" href="${ADMIN_NEWS}/${first.id}/edit">Edit</a>`,
      `href="${ADMIN_NEWS}/${first.id}/actions"`,
      `Public link: <a href="/news/${first.slug}" rel="noopener" target="_blank">/news/${first.slug}</a>`,
      'class="guide-footer"',
      'href="/admin/guide#public-site"',
      'class="entity-tabs"',
      "Save Changes",
    ]);
    expect(first.landed.html).not.toContain(
      `href="${ADMIN_NEWS}/${first.id}/images"`,
    );
    expect(first.landed.html).not.toContain(`${ADMIN_NEWS}/${first.id}/delete`);
    expect(boxText(first.landed.html, "name")).toBe("Launch & Learn");
    expect(boxText(first.landed.html, "metaTitle")).toBe("Launch <News>");
    expect(boxText(first.landed.html, "metaDescription")).toBe(
      "Launch details & dates",
    );
    expect(boxText(first.landed.html, "snippet")).toBe("Doors open at ten.");
    expect(boxText(first.landed.html, "content")).toBe(
      "Full **launch** details & more.",
    );

    // Bare /:id opens Edit tab; missing id 404s; storage-off images tab 404s and POST bounces.
    const bare = await app.get(`${ADMIN_NEWS}/${first.id}`);
    expect(bare.status).toBe(200);
    expect(boxText(bare.html, "name")).toBe("Launch & Learn");
    expect((await app.get(`${ADMIN_NEWS}/9999/edit`)).status).toBe(404);
    expect((await app.get(`${ADMIN_NEWS}/${first.id}/images`)).status).toBe(
      404,
    );
    const { followApp, response: storageOffPost } = await postRawForm(
      app,
      `${ADMIN_NEWS}/${first.id}/images`,
      boxText(bare.html, "csrfToken"),
      { imageIds: "1" },
    );
    expect(storageOffPost.status).toBe(302);
    const bounceTo = requireValue(
      storageOffPost.headers.get("location"),
      "storage-off bounce location",
    );
    expect(bounceTo).toContain(`${ADMIN_NEWS}/${first.id}/edit?`);
    expect((await followApp.get(bounceTo)).html).toContain(
      "File storage is not configured.",
    );

    // Two posts at the same later timestamp: newer insert tie-breaks first in the admin table.
    time.tick(60_000);
    const second = await createNewsPostForm(app, { name: "Second Post" });
    expect(boxText(second.landed.html, "snippet")).toBe("");
    expect(boxText(second.landed.html, "content")).toBe("");
    const third = await createNewsPostForm(app, { name: "Same-Minute Post" });

    const list = await app.get(ADMIN_NEWS);
    expectIncludesAll(list.html, [
      "<th>Name</th><th>Published</th><th></th>",
      `<a href="${ADMIN_NEWS}/${first.id}/edit">Launch &amp; Learn</a>`,
      "<td>2026-07-06 03:04</td>",
      `<a href="${ADMIN_NEWS}/${third.id}/edit">Same-Minute Post</a>`,
      "<td>2026-07-06 03:05</td>",
      `<a href="${ADMIN_NEWS}/${first.id}/delete">Delete</a>`,
    ]);
    expect(list.html).not.toContain("No news posts yet.");
    expect(list.html.indexOf("Same-Minute Post")).toBeLessThan(
      list.html.indexOf("Second Post"),
    );
    expect(list.html.indexOf("Second Post")).toBeLessThan(
      list.html.indexOf("Launch &amp; Learn"),
    );

    // Edit rewrites all six fields (slug normalised) without changing the published timestamp.
    time.tick(3_600_000);
    const edited = await followed(
      app,
      await app.submit(`${ADMIN_NEWS}/${second.id}/edit`, {
        content: "Updated body",
        metaDescription: "Updated meta description",
        metaTitle: "Updated Meta Title",
        name: "Spring Sale",
        slug: "  Spring Sale  ",
        snippet: "Half price.",
      }),
    );
    expectIncludesAll(edited.html, ["News post updated", "Half price."]);
    expect(boxText(edited.html, "slug")).toBe("spring-sale");
    expect(boxText(edited.html, "metaTitle")).toBe("Updated Meta Title");
    expect(boxText(edited.html, "metaDescription")).toBe(
      "Updated meta description",
    );
    expect(boxText(edited.html, "content")).toBe("Updated body");
    const listAfterEdit = await app.get(ADMIN_NEWS);
    expect(listAfterEdit.html).toContain(
      `<a href="${ADMIN_NEWS}/${second.id}/edit">Spring Sale</a></td><td>2026-07-06 03:05</td>`,
    );

    const keptSlug = await followed(
      app,
      await app.submit(`${ADMIN_NEWS}/${second.id}/edit`, {
        name: "Spring Sale Renamed",
        slug: "spring-sale",
      }),
    );
    expect(keptSlug.html).toContain("News post updated");

    const editErrors = [
      [
        { name: "", slug: "whatever" },
        "Post Name is required",
        'value="whatever"',
      ],
      [
        { name: "Bad Slug Name", slug: "Not A Valid Slug!" },
        "Slug must be lowercase letters and numbers separated by single hyphens or underscores",
        'value="Bad Slug Name"',
      ],
      [
        { name: "Collision", slug: first.slug },
        "already used by another news post",
        `value="${first.slug}"`,
      ],
    ] as const;
    for (const [fields, error, preserved] of editErrors) {
      const bad = await app.submit(`${ADMIN_NEWS}/${second.id}/edit`, fields);
      expect(bad.status).toBe(400);
      expectIncludesAll(bad.html, [error, preserved]);
    }
    const unchanged = await app.get(`${ADMIN_NEWS}/${second.id}/edit`);
    expect(boxText(unchanged.html, "name")).toBe("Spring Sale Renamed");
    expect(boxText(unchanged.html, "slug")).toBe("spring-sale");

    // Actions tab -> delete page -> wrong name fails -> matching name deletes & logs.
    const actions = await app.get(`${ADMIN_NEWS}/${first.id}/actions`);
    expect(actions.html).toContain(`href="${ADMIN_NEWS}/${first.id}/delete"`);

    const delPage = await app.get(`${ADMIN_NEWS}/${first.id}/delete`);
    expectIncludesAll(delPage.html, [
      `action="${ADMIN_NEWS}/${first.id}/delete"`,
      "Type the post name &quot;Launch &amp; Learn&quot; to confirm deletion.",
      'name="confirmIdentifier" placeholder="Launch &amp; Learn" required',
      "Delete News Post",
    ]);

    const wrongDel = await followed(
      app,
      await app.submit(`${ADMIN_NEWS}/${first.id}/delete`, {
        confirmIdentifier: "Wrong",
      }),
    );
    expect(wrongDel.html).toContain("does not match");

    const deleted = await followed(
      app,
      await app.submit(`${ADMIN_NEWS}/${first.id}/delete`, {
        confirmIdentifier: "Launch & Learn",
      }),
    );
    expect(deleted.html).toContain("News post deleted");
    expect(deleted.html).not.toContain("Launch &amp; Learn");

    const log = await activityLog(app);
    expectIncludesAll(log, [
      "News post 'Launch &amp; Learn' created",
      "News post 'Spring Sale' updated",
      "News post 'Launch &amp; Learn' deleted",
    ]);
  });
});
