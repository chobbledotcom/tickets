/** The form box of every declared field, built per request so each label
 *  follows the active language. */

import { t } from "#i18n";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import type {
  ChoiceField,
  InputField,
  TextareaField,
} from "#shared/forms/field.ts";
import { fieldCapOrNull } from "#shared/rest/field-caps.ts";
import type { FormField, FormFieldKind } from "#shared/rest/field-specs.ts";
import { MAX_RATING } from "#shared/validation/rating.ts";
import { validateDate } from "#templates/fields/validators.ts";

/** The text kinds and the box type each one shows. */
type TextKind = Exclude<FormFieldKind, "switch">;

const BOX_TYPES = {
  date: "date",
  name: "text",
  optionalUrl: "url",
  rating: "number",
  sealedText: "text",
  text: "text",
} as const satisfies Record<TextKind, InputField["type"]>;

/** The rule each text kind checks before the record reads the value. A kind
 *  that can hold no value takes a blank box. */
const BOX_RULES: Record<
  TextKind,
  Pick<InputField, "max" | "min" | "required" | "validate">
> = {
  date: { validate: validateDate },
  name: {},
  optionalUrl: { required: false },
  rating: { max: MAX_RATING, min: 1, required: false },
  sealedText: {},
  text: {},
};

/** One box: a text input, a text area, or a one-option checkbox group worth
 *  "1". */
type FieldBox<Key extends string> =
  | TextBox<Key>
  | TextareaField<Key>
  | ChoiceField<"checkbox-group", "1", Key>;

/** The translated hint, after its literal prefix, and where it shows. Nothing
 *  when the field declares neither text. */
const boxHint = (field: FormField): Pick<InputField, "hint" | "hintFirst"> => {
  const text = `${field.hintPrefix ?? ""}${
    field.hint === undefined ? "" : t(field.hint)
  }`;
  if (text === "") return {};
  return field.hintFirst === true
    ? { hint: text, hintFirst: true }
    : { hint: text };
};

/** The either/or pair, with its translated explanation, or nothing. */
const boxExclusive = (field: FormField): Pick<InputField, "exclusive"> =>
  field.exclusive === undefined
    ? {}
    : {
        exclusive: {
          other: field.exclusive.other,
          why: t(field.exclusive.why),
        },
      };

/** A switch box: the one-option checkbox group the status page uses. Its
 *  label travels on the option, so the group needs no separate legend. */
const switchBox = (field: FormField): ChoiceField<"checkbox-group", "1"> => ({
  ...boxExclusive(field),
  label: "",
  name: field.key,
  options: [{ label: t(field.label), value: "1" }],
  type: "checkbox-group",
});

/** The box's maxlength: the cap that the record's write checks. */
const boxCap = (field: FormField): Pick<InputField, "maxlength"> => {
  const max = fieldCapOrNull(field);
  return max === null ? {} : { maxlength: max };
};

/** One text box: with the required fact and type its field kind shows. */
type TextBox<Key extends string> = InputField<Key> & {
  readonly type: (typeof BOX_TYPES)[TextKind];
};

/** The facts every text box takes from its field: required unless the field
 *  declares a default, with the texts and rule the field declares. */
const textFacts = (field: FormField & { kind: TextKind }) => ({
  ...(field.autocomplete === undefined
    ? {}
    : { autocomplete: field.autocomplete }),
  ...boxHint(field),
  ...(field.default === undefined
    ? {}
    : { defaultValue: String(field.default) }),
  label: t(field.label),
  ...boxCap(field),
  name: field.key,
  ...(field.placeholder === undefined
    ? {}
    : { placeholder: t(field.placeholder) }),
  required: field.default === undefined,
  ...(field.requiredMessageKey === undefined
    ? {}
    : { requiredMessage: t(field.requiredMessageKey) }),
  ...BOX_RULES[field.kind],
});

/** A text box of the type its kind shows. A Markdown field takes a text
 *  area. */
const textBox = (
  field: FormField & { kind: TextKind },
): TextBox<string> | TextareaField =>
  field.markdown === true
    ? { ...textFacts(field), markdown: true, type: "textarea" }
    : { ...textFacts(field), type: BOX_TYPES[field.kind] };

/** The box of one field. */
const fieldBox = (field: FormField): FieldBox<string> => {
  if (field.kind === "switch") return switchBox(field);
  return textBox(field as FormField & { kind: TextKind });
};

/** The boxes of every field, in declaration order. */
const fieldBoxes = <const Fields extends readonly FormField[]>(
  fields: Fields,
): readonly FieldBox<Fields[number]["key"]>[] =>
  fields.map((field) => fieldBox(field) as FieldBox<Fields[number]["key"]>);

/** The per-request form of one field declaration. */
export const fieldsForm = <const Fields extends readonly FormField[]>(
  fields: Fields,
) => defineFieldsForm(() => fieldBoxes(fields));
