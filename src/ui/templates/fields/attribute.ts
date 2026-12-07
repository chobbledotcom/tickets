// effects: pure
/** Attribute editor forms: the attribute fields, and the option text. */

import { defineTextForm } from "#shared/forms/definition.ts";
import { ATTRIBUTE_FIELDS } from "#shared/records/attribute-fields.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getAttributeForm = fieldsForm(ATTRIBUTE_FIELDS);

export const attributeOptionForm = defineTextForm(
  "Option text",
  "text",
  "e.g. Beginner",
);
