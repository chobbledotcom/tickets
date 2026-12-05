// effects: pure
/** The modifier form, built from the modifier field list. */

import type { FormValues } from "#shared/forms/definition.ts";
import { MODIFIER_FIELDS } from "#shared/records/modifier-fields.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getModifierForm = fieldsForm(MODIFIER_FIELDS);

export type ModifierFormValues = FormValues<ReturnType<typeof getModifierForm>>;
