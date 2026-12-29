// effects: pure
/**
 * The site-page create and edit forms: name, slug, SEO meta, the Hidden
 * checkbox, and markdown content, derived from SITE_PAGE_FIELDS. The create
 * form asks for the slug without a public link. The edit form links to the
 * saved page.
 */

import { contentSlugField } from "#features/admin/content-form-fields.ts";
import { SITE_PAGE_FIELDS } from "#shared/records/content-fields.ts";
import { fieldsFormWithSlug } from "#templates/fields/record-fields.ts";

export const getSitePageForm = fieldsFormWithSlug(
  SITE_PAGE_FIELDS,
  contentSlugField(),
);

export const getSitePageEditForm = fieldsFormWithSlug(
  SITE_PAGE_FIELDS,
  contentSlugField("/page"),
);
