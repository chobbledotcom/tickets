// effects: pure
/** The form box of every declared field, built per request so each label
 *  follows the active language. */

import { t } from "#i18n";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import {
  type ChoiceField,
  type ChoiceOptions,
  definedProperties,
  type InputField,
  requireChoiceOptions,
} from "#shared/forms/field.ts";
import { firstOf } from "#shared/required-value.ts";
import { fieldCapOrNull } from "#shared/rest/field-caps.ts";
import {
  declaredDefault,
  type FormField,
  type FormFieldKind,
  type SelectChoice,
} from "#shared/rest/field-specs.ts";
import { largestCount } from "#shared/rest/kind-schemas.ts";
import { RecurringIntervalSchema } from "#shared/subscriptions/plan.ts";
import { parseSignedInt } from "#shared/validation/number.ts";
import { formattingHint } from "#templates/components/formatting-hint.ts";
import {
  type AnyFieldBox,
  BOX_RULES,
  BOX_TYPES,
  type ChoiceFilter,
  type CopyParams,
  type FieldBox,
  type FieldBoxes,
  type FreeTextBox,
  OPTIONAL_TEXT_KINDS,
  type TextBox,
  type TextKind,
} from "#templates/fields/box-types.ts";
import {
  blankThenPicklistOptions,
  catalogLabel,
  picklistOptions,
} from "#templates/fields/picklist-options.ts";
import {
  getSlugField,
  validateBookableDays,
  validateListingFields,
  wholeNumberFieldShape,
} from "#templates/fields/validators.ts";
import { ContactFieldSchema, ListingTypeSchema } from "#types";

export type { ChoiceFilter, CopyParams };

type FormFieldOf<Kind extends FormFieldKind> = Extract<
  FormField,
  { readonly kind: Kind }
>;

const mergedParams = (
  field: FormField,
  params?: CopyParams,
): CopyParams | undefined =>
  field.copyParams === undefined ? params : { ...params, ...field.copyParams };

const translated = (
  key: string | undefined,
  params?: CopyParams,
): string | undefined => (key === undefined ? undefined : t(key, params));

const boxHint = (
  field: FormField,
  params?: CopyParams,
): Pick<InputField, "hint" | "hintFirst" | "hintHtml"> => {
  const text = `${field.hintPrefix ?? ""}${
    field.hint === undefined ? "" : t(field.hint, params)
  }`;
  const html = definedProperties({
    hintHtml:
      "formattingHelp" in field && field.formattingHelp === true
        ? formattingHint()
        : field.hintHtml,
  });
  if (text === "") return html;
  return field.hintFirst === true
    ? { ...html, hint: text, hintFirst: true }
    : { ...html, hint: text };
};

const boxExclusive = (
  field: FormFieldOf<"switch">,
): Pick<InputField, "exclusive"> =>
  field.exclusive === undefined
    ? {}
    : {
        exclusive: {
          other: field.exclusive.other,
          why: t(field.exclusive.why),
        },
      };

const choiceBase = (field: FormField, params?: CopyParams) => ({
  ...boxHint(field, params),
  label: t(field.label, params),
  name: field.key,
});

const selectChoice = <TValue extends string>(
  field: FormField,
  options: ChoiceOptions<TValue>,
  params?: CopyParams,
  extra?: Pick<ChoiceField<"select">, "defaultValue" | "invalidMessage">,
): ChoiceField<"select", TValue> => ({
  ...choiceBase(field, params),
  ...extra,
  options,
  type: "select",
});

const checkboxGroupChoice = (
  field: FormField,
  options: ChoiceOptions<string>,
  validate: (value: string) => string | null,
  params?: CopyParams,
): ChoiceField<"checkbox-group"> => ({
  ...choiceBase(field, params),
  options,
  type: "checkbox-group",
  validate,
});

const switchBox = (
  field: FormFieldOf<"switch">,
  params?: CopyParams,
): ChoiceField<"checkbox-group", "1"> => ({
  ...boxExclusive(field),
  ...boxHint(field, params),
  label: field.legendLabel === undefined ? "" : t(field.legendLabel, params),
  name: field.key,
  options: [
    {
      label: t(
        field.optionLabel === undefined ? field.label : field.optionLabel,
        params,
      ),
      value: "1",
    },
  ],
  type: "checkbox-group",
});

const visibleChoices = (
  choices: readonly SelectChoice[],
  fieldKey: string,
  filter?: ChoiceFilter,
): readonly SelectChoice[] =>
  filter?.features === undefined
    ? choices
    : choices.filter(
        ({ feature, value }) =>
          feature === undefined ||
          filter.features?.[feature] !== false ||
          filter.values?.[fieldKey] === value,
      );

const selectBox = (
  field: FormFieldOf<"select">,
  params?: CopyParams,
  filter?: ChoiceFilter,
): ChoiceField<"select"> => {
  const choices = visibleChoices(field.choices, field.key, filter);
  const options = firstOf(
    choices.map(({ label, value }) => ({ label: t(label, params), value })),
    `The select field ${field.key} declares no choices`,
  );
  return selectChoice(
    field,
    options,
    params,
    definedProperties({
      defaultValue: defaultText(field),
      invalidMessage: translated(field.invalidMessageKey, params),
    }),
  );
};

const boxCap = (field: FormField): Pick<InputField, "maxlength"> => {
  const max = fieldCapOrNull(field);
  return max === null ? {} : { maxlength: max };
};

/** Numeric defaults on prices are minor-unit column defaults, not form text. */
const defaultText = (field: FormField): string | undefined => {
  const fallback = declaredDefault(field);
  return fallback === undefined ||
    (field.kind === "price" && typeof fallback === "number")
    ? undefined
    : String(fallback);
};

const textRequired = (
  field: FormFieldOf<TextKind>,
): Pick<InputField, "required"> => {
  if (field.required !== undefined) return { required: field.required };
  const fallback = declaredDefault(field);
  if (
    OPTIONAL_TEXT_KINDS.includes(field.kind) ||
    (field.kind === "price" && fallback !== undefined)
  ) {
    return {};
  }
  return { required: fallback === undefined };
};

const textFacts = (field: FormFieldOf<TextKind>, params?: CopyParams) => ({
  ...boxHint(field, params),
  ...boxCap(field),
  ...definedProperties({
    autocomplete: field.autocomplete,
    autofocus: field.autofocus,
    defaultValue: defaultText(field),
    parse: field.parse,
    pattern: field.pattern,
    placeholder: translated(field.placeholder, params),
    requiredMessage: translated(field.requiredMessageKey, params),
    title: translated(field.title, params),
    validate: field.validate,
  }),
  label: t(field.label, params),
  name: field.key,
  ...textRequired(field),
  ...BOX_RULES[field.kind],
});

const wholeNumberBox = (
  field: FormFieldOf<"count" | "optionalCount">,
  params: CopyParams | undefined,
  extra: Pick<InputField, "max" | "min" | "parse" | "required" | "validate">,
): TextBox<string, "number"> => ({
  ...textFacts(field, params),
  ...wholeNumberFieldShape(t(field.label, params)),
  ...extra,
});

const textBox = (
  field: FormFieldOf<TextKind>,
  params?: CopyParams,
): FreeTextBox<string, string> =>
  "markdown" in field && field.markdown === true
    ? { ...textFacts(field, params), markdown: true, type: "textarea" }
    : "multiline" in field && field.multiline === true
      ? { ...textFacts(field, params), type: "textarea" }
      : {
          ...textFacts(field, params),
          type:
            "inputType" in field && field.inputType === "url"
              ? "url"
              : BOX_TYPES[field.kind],
        };

type BoxBuilder<Kind extends FormFieldKind = FormFieldKind> = (
  field: FormFieldOf<Kind>,
  params?: CopyParams,
  filter?: ChoiceFilter,
) => AnyFieldBox;

const OTHER_BOXES: { [Kind in FormFieldKind]?: BoxBuilder<Kind> } = {
  contactFields: (field, params) =>
    checkboxGroupChoice(
      field,
      picklistOptions(
        ContactFieldSchema,
        catalogLabel("fields.listing.contact"),
      ),
      validateListingFields,
      params,
    ),
  count: (field, params) =>
    wholeNumberBox(field, params, {
      min: field.min ?? 0,
      required: field.required ?? true,
      ...definedProperties({
        max: field.max,
        parse: field.parse,
        validate: field.validate,
      }),
    }),
  durationDays: (field, params) => ({
    ...textFacts(field, params),
    parse: parseSignedInt,
    required: true,
    type: "number",
  }),
  listingType: (field, params) =>
    selectChoice(
      field,
      picklistOptions(ListingTypeSchema, catalogLabel("fields.listing.type")),
      params,
      { invalidMessage: t("fields.validation.listing_type") },
    ),
  optionalCount: (field, params) =>
    wholeNumberBox(field, params, { max: largestCount(field) }),
  price: (field, params) => ({
    ...textFacts(field, params),
    inputmode: "decimal",
    type: "text",
  }),
  recurringInterval: (field, params) =>
    selectChoice(
      field,
      blankThenPicklistOptions(
        t("fields.listing.recurring_interval_none"),
        RecurringIntervalSchema,
        "fields.listing.recurring_interval",
      ),
      params,
    ),
  select: selectBox,
  switch: switchBox,
  weekdays: (field, params) =>
    checkboxGroupChoice(
      field,
      requireChoiceOptions(
        t(field.label, params),
        VALID_DAY_NAMES.map((day) => ({ label: day, value: day })),
      ),
      validateBookableDays,
      params,
    ),
};

const fieldBox = (
  field: FormField,
  params?: CopyParams,
  filter?: ChoiceFilter,
): AnyFieldBox => {
  const build = OTHER_BOXES[field.kind];
  const merged = mergedParams(field, params);
  return {
    ...(build === undefined
      ? textBox(field as FormFieldOf<TextKind>, merged)
      : (build as BoxBuilder)(field, merged, filter)),
    ...definedProperties({ section: field.section, visible: field.visible }),
  };
};

/** The boxes of every field, in declaration order. */
export const fieldsToBoxes = <const Fields extends readonly FormField[]>(
  fields: Fields,
  params?: CopyParams,
  filter?: ChoiceFilter,
): FieldBoxes<Fields> =>
  fields.map((field) => fieldBox(field, params, filter)) as FieldBoxes<Fields>;

/** The per-request form of one field declaration. */
export const fieldsForm = <const Fields extends readonly FormField[]>(
  fields: Fields,
) => defineFieldsForm(() => fieldsToBoxes(fields));

/** The per-request form of one field declaration with a slug box after the
 *  first box. */
export const fieldsFormWithSlug = <
  const First extends FormField,
  const Rest extends readonly FormField[],
  const Slug extends InputField<"slug"> = InputField<"slug">,
>(
  fields: readonly [First, ...Rest],
  slugField: () => Slug = getSlugField as () => Slug,
) =>
  defineFieldsForm(() => {
    const [first, ...rest] = fields;
    return [
      fieldBox(first) as FieldBox<First>,
      slugField(),
      ...fieldsToBoxes(rest),
    ] as const;
  });

/** Per-request create and edit forms for one field list, with a slug on edit. */
export const sluggedFieldsForms = <
  const First extends FormField,
  const Rest extends readonly FormField[],
>(
  fields: readonly [First, ...Rest],
) => ({
  create: fieldsForm(fields),
  edit: fieldsFormWithSlug(fields),
});
