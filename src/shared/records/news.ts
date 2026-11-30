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
import { t } from "#i18n";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { removeRow, resultWrites } from "#shared/rest/record-command.ts";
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
  getAll: getNewsPostSummaries,
  load: records.news_posts.find,
  nameLabel: "news.name_label",
  surface: "news",
  write: resultWrites<
    NewsPost,
    NewsPostWriteInput & { slug?: string },
    "notFound" | "slugTaken"
  >({
    create: async (input, tx) => okResult(await createNewsPost(input, tx)),
    message: () => t("news.error.slug_taken"),
    notFound: "notFound",
    remove: removeRow((post) => deleteNewsPostWithImages(post.id)),
    transaction: "shared",
    update: (id, input, tx) => updateNewsPost(id, newsUpdateInput(input), tx),
  }),
});
