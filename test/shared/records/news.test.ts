/**
 * Technical record-command invariants for `newsRecord`: missing-slug guard and
 * racing delete before update.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { deleteNewsPostWithImages } from "#features/news/db.ts";
import { newsRecord } from "#features/news/record.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestNewsPost } from "#test-utils/db-helpers/misc.ts";
import {
  expectNotFoundAfterRacingDelete,
  testMissingUpdate,
} from "#test-utils/record-commands.ts";

const postInput = (name: string, slug?: string) => ({
  content: "Body",
  metaDescription: "",
  metaTitle: "",
  name,
  snippet: "",
  ...(slug === undefined ? {} : { slug }),
});

describeWithEnv("records > news", { db: true }, () => {
  testMissingUpdate(newsRecord, postInput("Gone", "gone"));

  it("answers not-found when the post is deleted before the write", async () => {
    const post = await createTestNewsPost("Vanishing");

    await expectNotFoundAfterRacingDelete(
      () => deleteNewsPostWithImages(post.id),
      () => newsRecord.update(post.id, postInput("Vanishing", post.slug)),
    );
  });

  it("refuses an update that does not carry the stored slug", async () => {
    const post = await createTestNewsPost("Slug guard");

    await expect(
      newsRecord.update(post.id, postInput("Renamed")),
    ).rejects.toThrow("A news post update must carry its slug");
  });
});
