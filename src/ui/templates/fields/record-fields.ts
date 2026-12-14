// effects: pure
/** The form box of every declared field, built per request so each label
 *  follows the active language. */

import { t } from "#i18n";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import type {
  ChoiceField,
  Field,
  InputField,
  TextareaField,
} from "#shared/forms/field.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { fieldCapOrNull } from "#shared/rest/field-caps.ts";
import { largestCount } from "#shared/rest/field-kinds.ts";
import type { FormField, FormFieldKind } from "#shared/rest/field-specs.ts";
import { MAX_RATING } from "#shared/validation/rating.ts";
import {
  getSlugField,
  validateDate,
  wholeNumberFieldShape,
} from "#templates/fields/validators.ts";

/** The text kinds and the box type each one shows. */
type TextKind = Exclude<FormFieldKind, "select" | "switch">;

/* jscpd:ignore-start -- static data, not code */
const BOX_TYPES = {
  count: "number",
  date: "date",
  name: "text",
  optionalCount: "number",
  optionalUrl: "url",
  price: "text",
  privateText: "text",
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
  count: {},
  date: { validate: validateDate },
  name: {},
  optionalCount: { min: 0, required: false },
  optionalUrl: { required: false },
  price: {},
  privateText: {},
  rating: { max: MAX_RATING, min: 1, required: false },
  sealedText: {},
  text: {},
};
/* jscpd:ignore-end */

/** One box: a text input, a text area, a one-option checkbox group worth
 *  "1", or a select of the field's choices. */
type FieldBox<
  Key extends string,
  Kind extends FormFieldKind = FormFieldKind,
> = Kind extends "switch"
  ? ChoiceField<"checkbox-group", "1", Key>
  : Kind extends "select"
    ? ChoiceField<"select", string, Key>
    : Kind extends "count" | "optionalCount" | "price"
      ? TextBox<Key>
      : TextBox<Key> | TextareaField<Key>;

/** The box of each field, keyed by its own kind. */
type FieldBoxes<Fields extends readonly FormField[]> = {
  readonly [Index in keyof Fields]: FieldBox<
    Fields[Index]["key"],
    Fields[Index]["kind"]
  >;
};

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
 *  label travels on the option unless the field declares a legend. */
const switchBox = (field: FormField): ChoiceField<"checkbox-group", "1"> => ({
  ...boxExclusive(field),
  ...boxHint(field),
  label: field.legendLabel === undefined ? "" : t(field.legendLabel),
  name: field.key,
  options: [{ label: t(field.optionLabel ?? field.label), value: "1" }],
  type: "checkbox-group",
});

/** A select box of the field's own choices. */
const selectBox = (
  field: FormField & { kind: "select" },
): ChoiceField<"select"> => {
  const choices = requireValue(
    field.choices,
    `The select field ${field.key} declares no choices`,
  );
  const options = firstOf(
    choices.map(({ label, value }) => ({
      label: t(label),
      value,
    })),
    `The select field ${field.key} declares no choices`,
  );
  return {
    ...boxHint(field),
    ...whenDefined("defaultValue", defaultText(field)),
    ...whenDefined(
      "invalidMessage",
      field.invalidMessageKey === undefined
        ? undefined
        : t(field.invalidMessageKey),
    ),
    label: t(field.label),
    name: field.key,
    options,
    type: "select",
  };
};

/** The box's maxlength: the cap that the record's write checks. */
const boxCap = (field: FormField): Pick<InputField, "maxlength"> => {
  const max = fieldCapOrNull(field);
  return max === null ? {} : { maxlength: max };
};

/** One text box: with the required fact and type its field kind shows. */
type TextBox<Key extends string> = InputField<Key> & {
  readonly type: (typeof BOX_TYPES)[TextKind];
};

/** One optional fact, or nothing when the field leaves it out. */
const whenDefined = <Key extends string, Value>(
  key: Key,
  value: Value | undefined,
): Partial<Record<Key, Value>> =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<Key, Value>>;

/** The text of a declared default, or nothing when the field declares none. */
const defaultText = (field: FormField): string | undefined =>
  field.default === undefined ? undefined : String(field.default);

/** The facts every text box takes from its field: required unless the field
 *  declares a default, with the texts and rule the field declares. */
const textFacts = (field: FormField & { kind: TextKind }) => ({
  ...whenDefined("autocomplete", field.autocomplete),
  ...boxHint(field),
  ...whenDefined("hintHtml", field.hintHtml),
  ...whenDefined("defaultValue", defaultText(field)),
  label: t(field.label),
  ...boxCap(field),
  name: field.key,
  ...whenDefined("parse", field.parse),
  ...whenDefined(
    "placeholder",
    field.placeholder === undefined ? undefined : t(field.placeholder),
  ),
  required: field.required ?? field.default === undefined,
  ...whenDefined(
    "requiredMessage",
    field.requiredMessageKey === undefined
      ? undefined
      : t(field.requiredMessageKey),
  ),
  ...whenDefined("validate", field.validate),
  ...BOX_RULES[field.kind],
});

/** The facts of a box that takes a whole number. */
const wholeNumberFacts = (
  field: FormField & { kind: "count" | "optionalCount" },
) => ({
  ...textFacts(field),
  ...wholeNumberFieldShape(t(field.label)),
});

/** A whole-number box. Its kind's own rule applies unless the field declares
 *  a parse or a check. */
const countBox = (field: FormField & { kind: "count" }): TextBox<string> => ({
  ...wholeNumberFacts(field),
  min: field.min ?? 0,
  required: field.required ?? true,
  ...whenDefined("parse", field.parse),
  ...whenDefined("validate", field.validate),
});

/** A whole-number box that can stay blank. The field gives the largest
 *  number that it accepts. */
const optionalCountBox = (
  field: FormField & { kind: "optionalCount" },
): TextBox<string> => ({
  ...wholeNumberFacts(field),
  max: largestCount(field),
  min: field.min ?? 0,
});

/** A money box. The field supplies its parse and its check. */
const priceBox = (field: FormField & { kind: "price" }): TextBox<string> => ({
  ...textFacts(field),
  inputmode: "decimal",
  type: "text",
});

/** A text box of the type its kind shows. A Markdown field takes a text
 *  area. */
const textBox = (
  field: FormField & { kind: TextKind },
): TextBox<string> | TextareaField =>
  field.markdown === true
    ? { ...textFacts(field), markdown: true, type: "textarea" }
    : { ...textFacts(field), type: BOX_TYPES[field.kind] };

/** The builders that do more than a text box. */
const OTHER_BOXES: Partial<
  Record<FormFieldKind, (field: FormField) => FieldBox<string>>
> = {
  count: (field) => countBox(field as FormField & { kind: "count" }),
  optionalCount: (field) =>
    optionalCountBox(field as FormField & { kind: "optionalCount" }),
  price: (field) => priceBox(field as FormField & { kind: "price" }),
  select: (field) => selectBox(field as FormField & { kind: "select" }),
  switch: switchBox,
};

/** The box of one field, in the section that the field names. */
const fieldBox = (field: FormField): FieldBox<string> => ({
  ...(OTHER_BOXES[field.kind] ?? textBox)(
    field as FormField & { kind: TextKind },
  ),
  ...whenDefined("section", field.section),
});

/** The boxes of every field, in declaration order. */
export const fieldsToBoxes = <const Fields extends readonly FormField[]>(
  fields: Fields,
): FieldBoxes<Fields> =>
  fields.map((field) => fieldBox(field)) as FieldBoxes<Fields>;

/** The per-request form of a builder that makes a fresh box list. */
export const fieldsFormFrom = <const Fields extends readonly Field[]>(
  getFields: () => Fields,
) => defineFieldsForm(getFields);

/** The per-request form of one field declaration. */
export const fieldsForm = <const Fields extends readonly FormField[]>(
  fields: Fields,
) => defineFieldsForm(() => fieldsToBoxes(fields));

/** An edit form's boxes: the create form's first box (the name), then the
 *  slug box, then the remaining boxes. */
export const withSlugAfterName = <const Fields extends readonly Field[]>(
  fields: Fields,
  missingNameMessage: string,
): readonly [Fields[number], InputField<"slug">, ...Fields[number][]] => {
  const [name, ...remaining] = firstOf(fields, missingNameMessage);
  return [name, getSlugField(), ...remaining];
};
