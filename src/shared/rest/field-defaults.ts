// effects: pure
/**
 * The values that a new row takes for the fields that a write leaves out. A
 * new row starts from these values. A field then keeps its declared default
 * where the table has a different default or none.
 */

import { FIELD_KINDS } from "#shared/rest/field-kinds.ts";
import {
  definedByFieldKey,
  type FieldSpecs,
} from "#shared/rest/field-specs.ts";

/** The starting value of each field of a new row, by field name. A kind that
 *  a new row must give, or that the table does not store, gives undefined. */
export const newRowDefaults = (
  fields: FieldSpecs,
): Readonly<Record<string, unknown>> =>
  definedByFieldKey(fields, (field) => FIELD_KINDS[field.kind].newRow(field));
