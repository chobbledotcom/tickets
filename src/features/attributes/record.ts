/**
 * The attribute record: its table, its one write rule, and its admin surface.
 * Its options are the child surface the pages and the JSON API both address.
 */

import type { TxScope } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import {
  type Attribute,
  type AttributeWithOptions,
  allAttributesWithOptionsPart,
  attributesOrder,
  attributeWithOptionsPart,
  deleteAttribute,
  getAttributeWithOptionsOnPrimary,
  scopeLeavesLinksBehind,
} from "./db.ts";
import type { AttributeInput } from "./fields.ts";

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

/* jscpd:ignore-start -- static data, not code */
export const attributeRecord = defineNamedRowRecord<
  RecordShapeOf<Attribute, AttributeInput, AttributeWithOptions>
>()({
  allPart: allAttributesWithOptionsPart,
  api: ADMIN_API_RESOURCES.attributes,
  checkTx: scopeRefusal,
  loadAfterWrite: getAttributeWithOptionsOnPrimary,
  nameLabel: "attributes.name_label",
  onDelete: (id) => deleteAttribute(id),
  onePart: attributeWithOptionsPart,
  order: attributesOrder,
  saveLanding: "attribute",
  surface: "attributes",
  table: tables.attributes,
});
/* jscpd:ignore-end */
