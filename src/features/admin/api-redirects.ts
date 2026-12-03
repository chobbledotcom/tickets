/**
 * Admin JSON API routes for redirects — accessible via API key or cookie+CSRF.
 * The audience and the write rule come from the redirect record. A redirect is
 * added and deleted, never edited, so the record gives no update mapper.
 */

import { REDIRECT_FIELDS } from "#shared/records/redirect-fields.ts";
import { redirectRecord } from "#shared/records/redirects.ts";
import { bodyMappers } from "#shared/rest/field-reads.ts";
import { recordApi } from "#shared/rest/record-api.ts";

const { toCreateInput } = bodyMappers(REDIRECT_FIELDS);

export const redirectApiRoutes = recordApi(redirectRecord, {
  stripKeys: ["from_index", "to_index"],
  toCreateInput,
});
