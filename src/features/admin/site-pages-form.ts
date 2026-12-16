// effects: pure
/**
 * The site-page create and edit forms: name, slug, SEO meta, the Hidden
 * checkbox, and markdown content, derived from SITE_PAGE_FIELDS. The create
 * form asks for the slug without a public link. The edit form links to the
 * saved page.
 */

import { SITE_PAGE_FIELDS } from "#shared/records/content-fields.ts";
import { contentFormWithSlug } from "./content-form-fields.ts";

export const getSitePageForm = contentFormWithSlug(SITE_PAGE_FIELDS);

export const getSitePageEditForm = contentFormWithSlug(
  SITE_PAGE_FIELDS,
  "/page",
);
