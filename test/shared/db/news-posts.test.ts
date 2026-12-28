/**
 * Technical database invariants for `news_posts` that are not observable over
 * HTTP: ciphertext at rest, pinned-timestamp guard, broken-image fallback,
 * request-context cache invalidation, and image-link cleanup.
 */

import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getDb, queryAll } from "#db/client.ts";
import { appendImageToItem, getImagesForItem } from "#db/images.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import {
  deleteNewsPostWithImages,
  hasNewsPostsPart,
  newsLinkRows,
} from "#features/news/db.ts";
import { BROKEN_IMAGE_FILENAME } from "#shared/images/broken.ts";
import { insertBrokenImage, makeImage } from "#test-utils/admin-images.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectEncryptedAtRest } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestNewsPost } from "#test-utils/db-helpers/misc.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { withExpectedError } from "#test-utils/mocks.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

describeWithEnv("db > news-posts", { db: true }, () => {
  const errors = setupErrorSpy();

  it("stores every free-text column and slug encrypted, with empty optionals unencrypted", async () => {
    const created = await createTestNewsPost("Launch day", {
      content: "We are **live**",
      created: "2026-07-06T12:00:00.000Z",
      metaDescription: "Launch description",
      metaTitle: "Launch | Acme",
      snippet: "We launched!",
    });
    const raw = await queryAll<{
      content: string;
      created: string;
      meta_description: string;
      meta_title: string;
      name: string;
      slug: string;
      slug_index: string;
      snippet: string;
    }>(
      sql`SELECT name, meta_title, meta_description, snippet, content, slug, slug_index, created FROM news_posts WHERE id = ${created.id}`,
    );
    expectEncryptedAtRest(
      raw[0]?.name,
      raw[0]?.meta_title,
      raw[0]?.meta_description,
      raw[0]?.snippet,
      raw[0]?.content,
      raw[0]?.slug,
    );
    assert(!raw[0]?.name.includes("Launch day"));
    expect(raw[0]?.slug_index).not.toBe("");
    assert(!raw[0]?.slug_index.includes("2026-07-06-launch-day"));
    expect(raw[0]?.created).toBe("2026-07-06T12:00:00.000Z");

    const bare = await createTestNewsPost("Bare post");
    const bareRaw = await queryAll<{ snippet: string; content: string }>(
      sql`SELECT snippet, content FROM news_posts WHERE id = ${bare.id}`,
    );
    expect(bareRaw[0]).toEqual({ content: "", snippet: "" });
  });

  it("disambiguates same-day, same-name slugs and rejects invalid pinned timestamps", async () => {
    for (const bad of ["", "not a date", "2026-02-30T10:00:00.000Z"]) {
      await expect(
        createTestNewsPost("Bad date", { created: bad }),
      ).rejects.toThrow("News post created is not a real timestamp");
    }
    expect(await readTestPart(hasNewsPostsPart())).toBe(false);

    const created = "2026-07-06T12:00:00.000Z";
    const first = await createTestNewsPost("Update", { created });
    const second = await createTestNewsPost("Update", { created });
    const third = await createTestNewsPost("Update", { created });
    expect([first.slug, second.slug, third.slug]).toEqual([
      "2026-07-06-update",
      "2026-07-06-update-2",
      "2026-07-06-update-3",
    ]);
  });

  it("projects the broken-image marker for a broken linked image", async () => {
    const post = await createTestNewsPost("Broken picture post");
    await appendImageToItem(await insertBrokenImage(), {
      id: post.id,
      kind: "news",
    });

    await enablePublicSite();
    await assertPublicHtml(
      "/news",
      `src="/image/${BROKEN_IMAGE_FILENAME}"`,
      post.name,
    );
    expect(
      errors.contains(`news post ${post.id} image decrypted to an empty value`),
    ).toBe(true);
    expect(
      errors.contains(
        `news post ${post.id} thumbnail image decrypted to an empty value`,
      ),
    ).toBe(true);
  });

  it("lists post names, invalidates the existence cache mid-request, and keeps images on delete", async () => {
    await withRequestContext(async () => {
      expect(await readTestPart(hasNewsPostsPart())).toBe(false);
      const post = await createTestNewsPost("Doomed");
      expect(await readTestPart(hasNewsPostsPart())).toBe(true);
      expect(await queryAll(newsLinkRows)).toEqual([
        { id: post.id, name: "Doomed" },
      ]);

      const image = await makeImage("Kept Image");
      await appendImageToItem(image.id, { id: post.id, kind: "news" });
      await deleteNewsPostWithImages(post.id);

      expect(await records.news_posts.find(post.id)).toBeNull();
      expect(await readTestPart(hasNewsPostsPart())).toBe(false);
      expect(await getImagesForItem("news", post.id)).toHaveLength(0);
      expect(
        await queryAll<{ id: number }>(
          sql`SELECT id FROM images WHERE id = ${image.id}`,
        ),
      ).toHaveLength(1);
    });
  });

  it("rolls back the post when activity logging fails", async () => {
    await getDb().execute(sql`
      CREATE TRIGGER fail_news_activity_log
      BEFORE INSERT ON activity_log
      BEGIN
        SELECT RAISE(ABORT, 'activity log write failed');
      END
    `);

    const { response } = await withExpectedError(() =>
      adminFormPost("/admin/site/news", { name: "Not saved" }),
    );

    expect(response.status).toBe(503);
    expect(await readTestPart(hasNewsPostsPart())).toBe(false);
  });
});
