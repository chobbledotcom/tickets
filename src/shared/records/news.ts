/**
 * The news-post record: its table, its one write rule, and its custom write
 * commands. News pages and the Site content editor both read this declaration.
 */

import {
  createNewsPost,
  deleteNewsPostWithImages,
  getNewsPostSummaries,
  type NewsPostWriteInput,
  updateNewsPost,
} from "#db/news-posts.ts";
import { records } from "#db/record-table.ts";
import { NEWS_FIELDS } from "#shared/records/content-fields.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { indexedResultWrites } from "#shared/rest/record-command.ts";
import { okResult } from "#shared/result.ts";
import type { NewsPost, NewsPostSummary } from "#types";

/** An update carries the slug the create generated. */
const newsUpdateInput = (
  input: NewsPostWriteInput & { slug?: string },
): NewsPostWriteInput & { slug: string } => {
  const slug = input.slug;
  if (slug === undefined) {
    throw new Error("A news post update must carry its slug");
  }
  return { ...input, slug };
};

export const newsRecord = defineNamedRowRecord<
  RecordShapeOf<
    NewsPost,
    NewsPostWriteInput & { slug?: string },
    NewsPost,
    never,
    NewsPostSummary
  >
>()({
  activityName: "News post",
  fields: NEWS_FIELDS,
  getAll: getNewsPostSummaries,
  load: records.news_posts.find,
  nameLabel: "news.name_label",
  surface: "news",
  write: indexedResultWrites<
    NewsPost,
    NewsPostWriteInput & { slug?: string },
    "slugTaken"
  >(
    {
      create: async (input, tx) => okResult(await createNewsPost(input, tx)),
      update: (id, input, tx) => updateNewsPost(id, newsUpdateInput(input), tx),
    },
    {
      destroy: (post) => deleteNewsPostWithImages(post.id),
      takenKey: "news.error.slug_taken",
      transaction: "shared",
    },
  ),
});
