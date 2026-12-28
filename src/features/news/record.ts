/**
 * The news-post record: its table, its one write rule, and its custom write
 * commands. News pages and the Site content editor both read this declaration.
 */

import { records } from "#db/record-table.ts";
import { NEWS_FIELDS } from "#shared/records/content-fields.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { indexedResultWrites } from "#shared/rest/record-command.ts";
import { okResult } from "#shared/result.ts";
import type { NewsPost, NewsPostSummary } from "#types";
import {
  createNewsPost,
  deleteNewsPostWithImages,
  type NewsPostWriteInput,
  newsPostSummariesPart,
  updateNewsPost,
} from "./db.ts";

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
  allPart: newsPostSummariesPart,
  fields: NEWS_FIELDS,
  nameLabel: "news.name_label",
  onePart: records.news_posts.onePart,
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
