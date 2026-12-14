/** Shared black-box helpers for the site-pages suites. */

import { expect } from "@std/expect";
import * as v from "valibot";
import { requireValue } from "#shared/required-value.ts";
import type { Api } from "#test/blackbox/api.ts";
import type { App, Fields } from "#test/blackbox/driver.ts";
import { followed, redirectOf } from "#test/blackbox/settings.ts";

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
  const landed = await followed(app, sent);
  const id = Number(
    requireValue(
      /\/admin\/site\/pages\/(\d+)\/edit/.exec(redirectOf(sent)),
      "site page create redirect id",
    )[1],
  );
  return { id, landed };
};

/** Create a site page via the admin JSON API and return its wire row. */
export const addSitePageApi = async (
  api: Api,
  body: Record<string, unknown>,
) => {
  const made = await api.post(API_SITE_PAGES, body);
  expect(made.status).toBe(201);
  return v.parse(SitePageEnvelope, made.body).page;
};

/** Assert every label appears in `html` in strictly increasing order. */
export const expectOrder = (html: string, labels: readonly string[]): void => {
  const positions = labels.map((label) => html.indexOf(label));
  for (const [index, position] of positions.entries()) {
    expect(position).toBeGreaterThan(-1);
    if (index > 0) expect(positions[index - 1]).toBeLessThan(position);
  }
};
