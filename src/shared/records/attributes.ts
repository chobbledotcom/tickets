/**
 * The attribute record: its table, its one write rule, and its admin surface.
 * Its options are the child surface the pages and the JSON API both address.
 */

import {
  type Attribute,
  type AttributeWithOptions,
  attributesOrder,
  deleteAttribute,
  getAllAttributesWithOptions,
  getAttributeWithOptions,
  getAttributeWithOptionsOnPrimary,
  scopeLeavesLinksBehind,
} from "#db/attributes.ts";
import type { TxScope } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { AttributeInput } from "#shared/records/attribute-fields.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";

/** Refuse a scope that leaves out a record that still uses the attribute. A
 * write that names no scope keeps the stored one. */
const scopeRefusal = async (
  tx: TxScope,
  id: number,
  { scope }: AttributeInput,
): Promise<string | null> =>
  scope !== undefined && (await scopeLeavesLinksBehind(tx, id, scope))
    ? t("attributes.scope_in_use")
    : null;

export const attributeRecord = defineNamedRowRecord<
  RecordShapeOf<Attribute, AttributeInput, AttributeWithOptions>
>()({
  api: ADMIN_API_RESOURCES.attributes,
  checkTx: scopeRefusal,
  nameLabel: "attributes.name_label",
  onDelete: (id) => deleteAttribute(id),
  order: attributesOrder,
  reads: {
    all: getAllAttributesWithOptions,
    one: getAttributeWithOptions,
    onePrimary: getAttributeWithOptionsOnPrimary,
  },
  saveLanding: "attribute",
  surface: "attributes",
  table: tables.attributes,
});
