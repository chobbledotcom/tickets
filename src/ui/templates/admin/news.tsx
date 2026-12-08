/**
 * Admin templates for Site → News: newest-first list, create form, Edit-tab
 * panel, and delete confirmation. The edit page is the shared tabbed entity
 * page (Edit / Images / Actions) built in `#routes/admin/news-page.ts`. This
 * file only supplies the Edit tab's form.
 */

import { t } from "#i18n";
import { newsPostEditForm, newsPostForm } from "#routes/admin/news-form.ts";
import { formatDatetimeShort } from "#shared/dates.ts";
import { newsRecord } from "#shared/records/news.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { rowDeleteLink } from "#templates/admin/delete-link.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  defineRecordPages,
  formFields,
} from "#templates/admin/resource-pages.tsx";
import { contentEntityEditPanel } from "#templates/admin/site-content.tsx";
import { WritableLink } from "#templates/admin/writable-only.tsx";
import type { NewsPost, NewsPostSummary } from "#types";

const LIST = "/admin/site/news";
const DeleteLink = rowDeleteLink(LIST);

const newsColumns: readonly TableColumn<NewsPostSummary>[] = [
  {
    cell: (post) => (
      <WritableLink href={`${LIST}/${post.id}/edit`}>{post.name}</WritableLink>
    ),
    header: () => t("news.name_column"),
  },
  {
    cell: (post) => formatDatetimeShort(post.created),
    header: () => t("news.created_column"),
  },
  {
    cell: (post) => <DeleteLink id={post.id} />,
    header: "",
  },
];

/** The news list and create pages. */
export const newsPages = defineRecordPages(newsRecord, {
  list: {
    add: "news.add",
    columns: newsColumns,
    empty: (
      <p>
        <em>{t("news.none")}</em>
      </p>
    ),
  },
  renderFields: formFields(() => newsPostForm),
});

/** The Edit tab's panel: pre-filled form (name, editable slug with public link,
 * SEO meta, snippet, markdown body) posting to the update route. */
export const newsEditPanel = contentEntityEditPanel<NewsPost>(
  LIST,
  newsPostEditForm,
);

export const adminNewsDeletePage = recordDeletePage<{
  id: number;
  name: string;
}>("newsDelete", {
  name: recordName,
});
