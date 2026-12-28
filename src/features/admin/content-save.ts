/**
 * One content write plus its activity line, committed atomically, then
 * redirected with the write's flash message.
 */

import { logActivity } from "#db/activity-log.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import type { EntityPage } from "#features/admin/entity-pages.ts";
import { type RouteTable, recordRoutes } from "#features/admin/route-tables.ts";
import { SITE_FORM, SITE_MULTIPART } from "#features/auth.ts";
import {
  type ImagePanelRecord,
  imagePanelRoutes,
} from "#features/images/item-routes.ts";
import { redirect } from "#features/response.ts";
import { adminDestination, type RecordAreaId } from "#shared/admin-surface.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import type { FieldSpecs } from "#shared/rest/field-specs.ts";
import type { RecordSurface } from "#shared/rest/record.ts";
import { normalizeSlug } from "#shared/slug.ts";

type SavedContent = {
  flashMessage: string;
  logMessage: string;
  path: string;
};

/** Write content and its activity row in one transaction. The callback can
 * reject before writing by returning a validation response. No activity is
 * then logged. */
export const saveContent = async <T>(
  write: (transaction: TxScope) => Promise<T | Response>,
  complete: (value: T) => SavedContent,
): Promise<Response> => {
  const saved = await withTransaction(async (transaction) => {
    const value = await write(transaction);
    if (value instanceof Response) return value;
    const completion = complete(value);
    await logActivity(completion.logMessage, undefined, undefined, transaction);
    return completion;
  });
  return saved instanceof Response
    ? saved
    : redirect(saved.path, saved.flashMessage, true);
};

/** The save path a Site content record shares: the record's Edit tab. */
export const contentPagePaths = (record: RecordSurface) => {
  const path = adminDestination(record.list).pattern;
  return { savePath: (id: number) => `${path}/${id}/edit` };
};

/** Read one checked content form plus its normalised slug. */
export const contentSlugInput = <const Fields extends FieldSpecs>(
  fields: Fields,
) => {
  const read = formInput(fields);
  return (
    values: Record<Fields[number]["key"], unknown> & { slug: string },
  ) => ({
    ...read(values),
    slug: normalizeSlug(values.slug),
  });
};

/** The route entries a Site content record binds: its page routes, its
 *  record page and tabs, and its image panel behind the site gates. */
export const contentRecordRoutes = <Area extends RecordAreaId, T>(
  record: { readonly surface: Area },
  pages: RouteTable,
  entityPage: Pick<EntityPage<never>, "renderTab">,
  images: ImagePanelRecord<T>,
) => ({
  ...recordRoutes(record, pages, entityPage),
  ...imagePanelRoutes({
    auth: { form: SITE_FORM, multipart: SITE_MULTIPART },
    ...images,
  }),
});
