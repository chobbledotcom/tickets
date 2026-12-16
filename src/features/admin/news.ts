/**
 * Admin CRUD for news posts, under Site → News. Owner + editor (the site
 * gates). Posts are a flat newest-first list with no ordering controls. The
 * news record owns the writes. The entity page and the image panel are the
 * custom routes beside the generated six.
 */

import { records } from "#db/record-table.ts";
import { settingsRead } from "#db/settings/read.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { newsRecord } from "#shared/records/news.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { normalizeSlug } from "#shared/slug.ts";
import {
  adminNewsDeletePage,
  getNewsListPage,
  newsNewPage,
} from "#templates/admin/news.tsx";
import { seoContentInput } from "./content-form-fields.ts";
import { contentPagePaths, contentRecordRoutes } from "./content-save.ts";
import { newsPostEditForm, newsPostForm } from "./news-form.ts";
import { newsPage } from "./news-page.ts";

type NewsContentValues = Parameters<typeof seoContentInput>[0] & {
  snippet: string;
};

const newsContentInput = (values: NewsContentValues) => ({
  ...seoContentInput(values),
  snippet: values.snippet,
});

const pages = recordPages(newsRecord, {
  ...contentPagePaths(newsRecord),
  editForm: newsPostEditForm,
  form: newsPostForm,
  renderDelete: adminNewsDeletePage,
  renderEditError: newsPage.renderEditError,
  renderList: (rows, session, success) =>
    getNewsListPage(settingsRead.newsIntroText)(rows, session, success),
  renderNew: newsNewPage,
  toEditInput: (values: NewsContentValues & { slug: string }) => ({
    ...newsContentInput(values),
    slug: normalizeSlug(values.slug),
  }),
  toInput: newsContentInput,
});

export const adminHandlers = defineAdminRoutes(
  contentRecordRoutes(newsRecord, pages, newsPage, {
    itemType: "news",
    load: records.news_posts.find,
    nameOf: (post) => post.name,
  }),
);
