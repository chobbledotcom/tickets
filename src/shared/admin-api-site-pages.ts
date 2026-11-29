// effects: pure
/**
 * The site pages' wire shapes: one page row and the write bodies of a content
 * page and a fixed page. The resource table and every route read them from
 * here.
 */

import * as v from "valibot";
import {
  apiBodyPair,
  fieldViews,
  optionalTextField,
  switchField,
  textField,
} from "#shared/rest/api-body-fields.ts";

/** The writable fields one site-page body carries. The field list repeats the
 *  shape uptime-kuma's own schemas spell. The two domains share nothing, so
 *  the matcher's finding is marked. */
/* jscpd:ignore-start */
const sitePageFields = {
  content: optionalTextField("content"),
  hidden: switchField("hidden"),
  meta_description: optionalTextField("meta_description"),
  meta_title: optionalTextField("meta_title"),
  name: textField("name"),
  slug: textField("slug", "Slug is required"),
};
const sitePageBodies = apiBodyPair(sitePageFields, {
  updateOnly: {
    parent: v.nullable(v.number("parent must be a page id or null")),
  },
});
/* jscpd:ignore-end */

/** The body a site-page update accepts: every writable field optional. */
export const UpdateSitePageBodySchema = sitePageBodies.update;

/** The body a fixed-page update accepts: the content, which a silent body
 *  leaves as stored. A fixed page has no other writable field. */
export const FixedPageBodySchema = apiBodyPair({
  content: sitePageFields.content,
}).update;

/** The body a site-page create accepts. A new page is always a root page, so
 *  the create body carries no parent. The server stores the form's defaults
 *  for a silent field (empty text, a visible page), so only the name and the
 *  slug are required. */
export const CreateSitePageBodySchema = sitePageBodies.create;

/** One site page as the admin API answers with it. A content page answers
 *  every field. A fixed page (home, contact and terms — not site_pages rows)
 *  answers only its name and its content. `parent` names the page this page
 *  nests under, null at the top level. */
export const SitePageRowSchema = v.looseObject({
  ...fieldViews(sitePageFields, "update"),
  id: v.optional(v.number()),
  parent: v.nullable(v.number("parent must be a page id or null")),
});

export type AdminApiSitePage = v.InferOutput<typeof SitePageRowSchema>;
