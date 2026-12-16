// effects: pure
/**
 * The news-post create and edit forms derived from NEWS_FIELDS. A new post's
 * `/news/:slug` permalink is auto-generated, so only the edit form carries the
 * editable slug with its public link.
 */

import { NEWS_FIELDS } from "#shared/records/content-fields.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";
import { contentFormWithSlug } from "./content-form-fields.ts";

export const getNewsPostForm = fieldsForm(NEWS_FIELDS);

export const getNewsPostEditForm = contentFormWithSlug(NEWS_FIELDS, "/news");
