/**
 * Admin CRUD for news posts, under Site → News. Owner + editor (the site
 * gates). Posts are a flat newest-first list with no ordering controls. The
 * news record owns the writes. The entity page and the image panel are the
 * custom routes beside the generated six.
 */

import { records } from "#db/record-table.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  contentPagePaths,
  contentRecordRoutes,
  contentSlugInput,
} from "#features/admin/content-save.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { NEWS_FIELDS } from "#shared/records/content-fields.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { newsPage } from "./admin-page.ts";
import {
  adminNewsDeletePage,
  getNewsListPage,
  newsNewPage,
} from "./admin-templates.tsx";
import { getNewsPostEditForm, getNewsPostForm } from "./form.ts";
import { newsRecord } from "./record.ts";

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
