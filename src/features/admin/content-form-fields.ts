// effects: pure
/**
 * Shared slug field for the Site tab's content editors (Pages, News). Each
 * editor's fields live in `#shared/records/content-fields.ts`.
 */

import { t } from "#i18n";
import { slugFieldBase } from "#templates/fields/validators.ts";

/** Per-request slug box for the Site content editors (Pages, News). The edit
 *  form passes a public prefix to link to the saved page. The create form
 *  omits it so a restored slug never renders a 404 link. */
export const contentSlugField = (publicPrefix?: string) => () =>
  ({
    ...slugFieldBase(),
    hint: t("common.slug_public_hint"),
    // Present only on edit forms — an absent prefix renders no public link.
    ...(publicPrefix === undefined
      ? {}
      : { publicLinkPath: (slug: string) => `${publicPrefix}/${slug}` }),
  }) as const;
