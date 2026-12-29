// effects: pure
/** The modifier form, built from the modifier field list. */

import type { FormValues } from "#shared/forms/definition.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";
import { MODIFIER_FIELDS } from "./fields.ts";

export const getModifierForm = fieldsForm(MODIFIER_FIELDS);

export type ModifierFormValues = FormValues<typeof getModifierForm>;
