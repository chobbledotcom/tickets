/** Shared black-box helpers for the site-pages suites. */

import * as v from "valibot";
import { type Api, expectJson } from "#test/blackbox/api.ts";
import type { App, Fields } from "#test/blackbox/driver.ts";
import { followed, idFromRedirect } from "#test/blackbox/settings.ts";

export const ADMIN_SITE_PAGES = "/admin/site/pages";
export const API_SITE_PAGES = "/api/admin/site-pages";

export const SitePageRow = v.object({
  content: v.string(),
  hidden: v.boolean(),
  id: v.number(),
  meta_description: v.string(),
  meta_title: v.string(),
  name: v.string(),
  parent: v.nullable(v.number()),
  slug: v.string(),
  sort_order: v.number(),
});

export const SitePageEnvelope = v.object({ page: SitePageRow });
export const SitePageListEnvelope = v.object({
  "site-pages": v.array(SitePageRow),
});

/** Create a site page via the admin HTML form and return its id and edit page. */
export const createSitePageForm = async (app: App, fields: Fields) => {
  const sent = await app.submit(
    `${ADMIN_SITE_PAGES}/new`,
    fields,
    ADMIN_SITE_PAGES,
  );
  return {
    id: idFromRedirect(sent, ADMIN_SITE_PAGES),
    landed: await followed(app, sent),
  };
};

/** Create a site page via the admin JSON API and return its wire row. */
export const addSitePageApi = async (api: Api, body: Record<string, unknown>) =>
  expectJson(await api.post(API_SITE_PAGES, body), 201, SitePageEnvelope).page;
