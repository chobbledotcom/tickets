// effects: pure
/** The attribute fields: the stored row, the write input, the API bodies, the
 *  JSON body read, and the form derive from this one list. */

import {
  AttributeScopeSchema,
  DEFAULT_ATTRIBUTE_SCOPE,
} from "#db/attributes/target.ts";
import type { FieldsInput, FormField } from "#shared/rest/field-specs.ts";
import {
  keyedLabel,
  picklistOptions,
} from "#templates/fields/picklist-options.ts";

export const ATTRIBUTE_FIELDS = [
  {
    key: "name",
    kind: "name",
    label: "attributes.name_label",
    placeholder: "attributes.name_placeholder",
  },
  {
    choices: picklistOptions(
      AttributeScopeSchema,
      keyedLabel("attributes.scope"),
    ),
    default: DEFAULT_ATTRIBUTE_SCOPE,
    hint: "attributes.scope_hint",
    invalidMessageKey: "attributes.scope_invalid",
    key: "scope",
    kind: "select",
    label: "attributes.scope_label",
  },
] as const satisfies readonly FormField[];

/** What a write of an attribute sets. A create that names no scope gets the
 *  default scope. */
export type AttributeInput = Pick<
  FieldsInput<typeof ATTRIBUTE_FIELDS>,
  "name"
> &
  Partial<FieldsInput<typeof ATTRIBUTE_FIELDS>> & { sortOrder?: number };
