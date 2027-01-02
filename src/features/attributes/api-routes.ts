/**
 * Admin JSON API routes for listing attributes and their options — accessible
 * via API key or cookie+CSRF. The audience and the write path come from the
 * attribute record.
 */

import { loadAttributeOptionParent } from "#features/admin/child-parent-loaders.ts";
import type { ADMIN_API_RESOURCES } from "#shared/admin-api/resources.ts";
import { snakeCaseKeys } from "#shared/column-names.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";
import { recordTextChild } from "#shared/rest/child-surface.ts";
import { bodyMappers } from "#shared/rest/field-reads.ts";
import { recordApi } from "#shared/rest/record-api.ts";
import { okResult } from "#shared/result.ts";
import { attributeOptionWrites } from "./admin-routes.ts";
import { ATTRIBUTE_FIELDS } from "./fields.ts";
import { attributeRecord } from "./record.ts";

/** JSON body accepted by POST /api/admin/attributes */
export type CreateAttributeBody = ApiBody<
  typeof ADMIN_API_RESOURCES.attributes.createBodySchema
>;

/** JSON body accepted by PUT /api/admin/attributes/:attributeId */
export type UpdateAttributeBody = ApiBody<
  typeof ADMIN_API_RESOURCES.attributes.updateBodySchema
>;

const attributeInputs = bodyMappers(ATTRIBUTE_FIELDS);

export const apiHandlers = recordApi(attributeRecord, {
  childHandlers: {
    options: recordTextChild(attributeRecord, "options", {
      childLabel: "Attribute option",
      loadForAdd: loadAttributeOptionParent,
      textLabelKey: "attributes.option_label",
      writes: attributeOptionWrites,
    }),
  },
  // The record API renames only the top-level keys. The row came from an
  // AttributeWithOptions, so its options are attribute option rows.
  projectResponse: (row) => ({
    ...row,
    options: row.options.map(snakeCaseKeys),
  }),
  toCreateInput: attributeInputs.toCreateInput,
  toUpdateInput: (body, existing) => {
    const parsed = attributeInputs.toUpdateInput(body, existing);
    if (!parsed.ok || body.scope !== undefined) return parsed;
    return okResult({ name: parsed.value.name });
  },
});
