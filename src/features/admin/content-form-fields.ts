// effects: pure
/**
 * Shared slug-after-name form builder for the Site tab's content editors
 * (Pages, News). Each editor's fields live in `#shared/records/content-fields.ts`.
 */

import { t } from "#i18n";
import type { FormField } from "#shared/rest/field-specs.ts";
import {
  fieldsFormFrom,
  fieldsToBoxes,
} from "#templates/fields/record-fields.ts";
import { slugFieldBase } from "#templates/fields/validators.ts";

/** The editable slug field shared by the Site content editors (Pages, News).
 *  The edit form passes a public prefix to link to the saved page. The create
 *  form omits it so a restored slug never renders a 404 link. */
const contentSlugField = (publicPrefix?: string) =>
  ({
    ...slugFieldBase(),
    hint: t("common.slug_public_hint"),
    // Present only on edit forms — an absent prefix renders no public link.
    ...(publicPrefix === undefined
      ? {}
      : { publicLinkPath: (slug: string) => `${publicPrefix}/${slug}` }),
  }) as const;

/** Per-request form builder for a content editor with the slug after its name. */
export const contentFormWithSlug = <
  const First extends FormField,
  const Rest extends readonly FormField[],
>(
  fields: readonly [First, ...Rest],
  publicPrefix?: string,
) =>
  fieldsFormFrom(() => {
    const [first, ...rest] = fields;
    return [
      fieldsToBoxes([first])[0],
      contentSlugField(publicPrefix),
      ...fieldsToBoxes(rest),
    ] as const;
  });
