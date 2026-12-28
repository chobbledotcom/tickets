/**
 * The news entity page: the shared Site-content tabbed page (Edit / Images /
 * Actions) bound to a news post. News is Site-gated. The delete confirmation
 * and every POST sub-action keep their own routes in news.ts, so this file owns
 * only the GET surface. A bare /admin/site/news/:id lands on the Edit tab, and
 * /admin/site/news/:id/edit resolves to it too.
 */

import { records } from "#db/record-table.ts";
import type { EditEntityPage } from "#features/admin/entity-write-tab.ts";
import { defineRecordContentPage } from "#features/admin/site-content-page.ts";
import type { NewsPost } from "#types";
import { newsEditPanel } from "./admin-templates.tsx";
import { newsRecord } from "./record.ts";

/** The tabbed news page. */
export const newsPage: EditEntityPage<NewsPost> = defineRecordContentPage(
  newsRecord,
  {
    editPanel: newsEditPanel,
    entityPart: records.news_posts.onePart,
    itemType: "news",
    navRoute: "news",
  },
);
