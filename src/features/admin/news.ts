/**
 * Admin CRUD for news posts, under Site → News. Owner + editor (the site
 * gates). Posts are a flat newest-first list with no ordering controls. The
 * news record owns the writes. The entity page and the image panel are the
 * custom routes beside the generated six.
 */

import { records } from "#db/record-table.ts";
import { settingsRead } from "#db/settings/read.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { NEWS_FIELDS } from "#shared/records/content-fields.ts";
import { newsRecord } from "#shared/records/news.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import {
  adminNewsDeletePage,
  getNewsListPage,
  newsNewPage,
} from "#templates/admin/news.tsx";
import {
  contentPagePaths,
  contentRecordRoutes,
  contentSlugInput,
} from "./content-save.ts";
import { getNewsPostEditForm, getNewsPostForm } from "./news-form.ts";
import { newsPage } from "./news-page.ts";

const pages = recordPages(newsRecord, {
  ...contentPagePaths(newsRecord),
  editForm: getNewsPostEditForm(),
  form: getNewsPostForm(),
  renderDelete: adminNewsDeletePage,
  renderEditError: newsPage.renderEditError,
  renderList: (rows, session, success) =>
    getNewsListPage(settingsRead.newsIntroText)(rows, session, success),
  renderNew: newsNewPage,
  toEditInput: contentSlugInput(NEWS_FIELDS),
  toInput: formInput(NEWS_FIELDS),
});

export const adminHandlers = defineAdminRoutes(
  contentRecordRoutes(newsRecord, pages, newsPage, {
    itemType: "news",
    load: records.news_posts.find,
    nameOf: (post) => post.name,
  }),
);
