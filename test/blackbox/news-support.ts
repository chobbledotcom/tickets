/** Shared black-box helpers for the admin and public news test suites. */

import type { App, Fields } from "#test/blackbox/driver.ts";
import { boxText, followed, idFromRedirect } from "#test/blackbox/settings.ts";

export const ADMIN_NEWS = "/admin/site/news";

/** Create a news post through the admin form and return its id, slug, and edit page. */
export const createNewsPostForm = async (app: App, fields: Fields) => {
  const sent = await app.submit(`${ADMIN_NEWS}/new`, fields, ADMIN_NEWS);
  const landed = await followed(app, sent);
  return {
    id: idFromRedirect(sent, ADMIN_NEWS),
    landed,
    slug: boxText(landed.html, "slug"),
  };
};
