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
  type TextareaField,
} from "#shared/forms/field.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { fieldCapOrNull } from "#shared/rest/field-caps.ts";
import { optionalCountRange } from "#shared/rest/field-kinds.ts";
import type { FormField, FormFieldKind } from "#shared/rest/field-specs.ts";
import {
  type RecurringIntervalChoice,
  RecurringIntervalSchema,
} from "#shared/subscriptions/plan.ts";
import { parseSignedInt } from "#shared/validation/number.ts";
import { MAX_RATING } from "#shared/validation/rating.ts";
import { formattingHint } from "#templates/components/formatting-hint.ts";
import {
  blankThenPicklistOptions,
  catalogLabel,
  picklistOptions,
} from "#templates/fields/picklist-options.ts";
import {
  getSlugField,
  validateBookableDays,
  validateDate,
  validateDatetime,
  validateListingFields,
  wholeNumberCheck,
  wholeNumberFieldShape,
} from "#templates/fields/validators.ts";
import {
  ContactFieldSchema,
  type ListingType,
  ListingTypeSchema,
  MAX_DURATION_DAYS,
} from "#types";

/** Interpolation parameters passed to `t(...)` when building boxes. */
export type CopyParams = Record<string, unknown>;

type TextKind = Exclude<
  FormFieldKind,
  | "contactFields"
  | "listingType"
  | "recurringInterval"
  | "select"
  | "switch"
  | "weekdays"
>;

/* jscpd:ignore-start -- static data, not code */
const BOX_TYPES = {
  count: "number",
  date: "date",
  datetime: "datetime",
  durationDays: "number",
  name: "text",
  optionalCount: "number",
  optionalDatetime: "datetime",
  optionalUrl: "url",
  price: "text",
  privateText: "text",
  rating: "number",
  sealedText: "text",
  text: "text",
} as const satisfies Record<TextKind, InputField["type"]>;

const BOX_RULES: Record<
  TextKind,
  Pick<InputField, "max" | "min" | "required" | "validate">
> = {
  count: {},
  date: { validate: validateDate },
  datetime: { validate: validateDatetime },
  durationDays: {
    max: MAX_DURATION_DAYS,
    min: 1,
    validate: wholeNumberCheck(() => t("fields.validation.duration_whole")),
  },
  name: {},
  optionalCount: { required: false },
  optionalDatetime: { validate: validateDatetime },
  optionalUrl: { required: false },
  price: {},
  privateText: {},
  rating: { max: MAX_RATING, min: 1, required: false },
  sealedText: {},
  text: {},
};
/* jscpd:ignore-end */

/** Kinds that allow a blank box by default unless `required` is declared. */
const OPTIONAL_TEXT_KINDS: ReadonlySet<TextKind> = new Set([
  "datetime",
  "optionalDatetime",
  "privateText",
]);

type TextBox<
  Key extends string,
  Type extends InputField["type"] = (typeof BOX_TYPES)[TextKind],
  Section extends string = string,
> = InputField<Key, Section> & { readonly type: Type };

type FreeTextBox<Key extends string, Section extends string> =
  | TextBox<Key, InputField["type"], Section>
  | TextareaField<Key, Section>;

type SectionOf<Spec> = Spec extends {
  readonly section: infer S extends string;
}
  ? S
  : string;

type BoxLayout<Spec> = Pick<Spec, keyof Spec & "section"> &
  ("visible" extends keyof Spec ? Pick<Spec, "visible"> : { visible?: never });

type CountRequired<Spec> = Spec extends { readonly required: false }
  ? unknown
  : { readonly required: true };

type KindBoxMap<
  Key extends string,
  Section extends string,
  Spec extends FormField,
> = {
  contactFields: ChoiceField<"checkbox-group", string, Key, Section>;
  count: TextBox<Key, "number", Section> & CountRequired<Spec>;
  date: FreeTextBox<Key, Section>;
  datetime: TextBox<Key, "datetime", Section>;
  durationDays: TextBox<Key, "number", Section> & { readonly required: true };
  listingType: ChoiceField<"select", ListingType, Key, Section>;
  name: FreeTextBox<Key, Section>;
  optionalCount: TextBox<Key, "number", Section>;
  optionalDatetime: TextBox<Key, "datetime", Section>;
  optionalUrl: FreeTextBox<Key, Section>;
  price: TextBox<Key, "text", Section>;
  privateText: FreeTextBox<Key, Section>;
  rating: TextBox<Key, "number", Section>;
  recurringInterval: ChoiceField<
    "select",
    RecurringIntervalChoice,
    Key,
    Section
  >;
  sealedText: FreeTextBox<Key, Section>;
  select: ChoiceField<"select", string, Key, Section>;
  switch: ChoiceField<"checkbox-group", "1", Key, Section>;
  text: FreeTextBox<Key, Section>;
  weekdays: ChoiceField<"checkbox-group", string, Key, Section>;
};

type FieldBox<Spec extends FormField> = Spec extends unknown
  ? KindBoxMap<Spec["key"], SectionOf<Spec>, Spec>[Spec["kind"]] &
      BoxLayout<Spec>
  : never;

type AnyFieldBox =
  | ChoiceField<"checkbox-group">
  | ChoiceField<"select">
  | FreeTextBox<string, string>;

/** The box of each field, keyed by its own kind and section. */
type FieldBoxes<Fields extends readonly FormField[]> = {
  readonly [Index in keyof Fields]: FieldBox<Fields[Index]>;
};

const mergedParams = (
  field: FormField,
  params?: CopyParams,
): CopyParams | undefined =>
  field.copyParams === undefined ? params : { ...params, ...field.copyParams };

const translated = (
  key: string | undefined,
  params?: CopyParams,
): string | undefined => (key === undefined ? undefined : t(key, params));

/** The translated hint, after its literal prefix, plus any HTML hint. */
const boxHint = (
  field: FormField,
  params?: CopyParams,
): Pick<InputField, "hint" | "hintFirst" | "hintHtml"> => {
  const text = `${field.hintPrefix ?? ""}${
    field.hint === undefined ? "" : t(field.hint, params)
  }`;
  const html = definedProperties({
    hintHtml: field.formattingHelp === true ? formattingHint() : field.hintHtml,
  });
  if (text === "") return html;
  return field.hintFirst === true
    ? { ...html, hint: text, hintFirst: true }
    : { ...html, hint: text };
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

/** Shared label, name, and hint properties for choice controls. */
const choiceBase = (field: FormField, params?: CopyParams) => ({
  ...boxHint(field, params),
  label: t(field.label, params),
  name: field.key,
});

/** A select box with pre-built options and optional extra properties. */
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

/** A checkbox-group box with pre-built options and validator. */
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

/** A switch box: a one-option checkbox group worth "1". */
const switchBox = (
  field: FormField,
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

/** A select box of the field's own choices. */
const selectBox = (
  field: FormField & { kind: "select" },
  params?: CopyParams,
): ChoiceField<"select"> => {
  const missing = `The select field ${field.key} declares no choices`;
  const choices = requireValue(field.choices, missing);
  const options = firstOf(
    choices.map(({ label, value }) => ({ label: t(label, params), value })),
    missing,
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

/** The box's maxlength: the cap that the record's write checks. */
const boxCap = (field: FormField): Pick<InputField, "maxlength"> => {
  const max = fieldCapOrNull(field);
  return max === null ? {} : { maxlength: max };
};

/** Numeric defaults on prices are minor-unit column defaults, not form text. */
const defaultText = (field: FormField): string | undefined =>
  field.default === undefined ||
  (field.kind === "price" && typeof field.default === "number")
    ? undefined
    : String(field.default);

const textRequired = (
  field: FormField & { kind: TextKind },
): Pick<InputField, "required"> => {
  if (field.required !== undefined) return { required: field.required };
  if (
    OPTIONAL_TEXT_KINDS.has(field.kind) ||
    (field.kind === "price" && field.default !== undefined)
  ) {
    return {};
  }
  return { required: field.default === undefined };
};

/** The facts every text box takes from its field. */
const textFacts = (
  field: FormField & { kind: TextKind },
  params?: CopyParams,
) => ({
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

/** Shared whole-number input box builder for `count` and `optionalCount`. */
const wholeNumberBox = (
  field: FormField & { kind: "count" | "optionalCount" },
  params: CopyParams | undefined,
  extra: Pick<InputField, "max" | "min" | "parse" | "required" | "validate">,
): TextBox<string, "number"> => ({
  ...textFacts(field, params),
  ...wholeNumberFieldShape(t(field.label, params)),
  ...extra,
});

/** A text box of the type its kind shows. A Markdown or multiline field takes a
 *  textarea. */
const textBox = (
  field: FormField & { kind: TextKind },
  params?: CopyParams,
): FreeTextBox<string, string> =>
  field.markdown === true
    ? { ...textFacts(field, params), markdown: true, type: "textarea" }
    : field.multiline === true
      ? { ...textFacts(field, params), type: "textarea" }
      : {
          ...textFacts(field, params),
          type: field.inputType === "url" ? "url" : BOX_TYPES[field.kind],
        };

type BoxBuilder = (field: FormField, params?: CopyParams) => AnyFieldBox;

/** The builders that do more than a text box. */
const OTHER_BOXES: Partial<Record<FormFieldKind, BoxBuilder>> = {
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
    wholeNumberBox(field as FormField & { kind: "count" }, params, {
      min: field.min ?? 0,
      required: field.required ?? true,
      ...definedProperties({
        max: field.max,
        parse: field.parse,
        validate: field.validate,
      }),
    }),
  durationDays: (field, params) => ({
    ...textFacts(field as FormField & { kind: "durationDays" }, params),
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
    wholeNumberBox(
      field as FormField & { kind: "optionalCount" },
      params,
      optionalCountRange(field),
    ),
  price: (field, params) => ({
    ...textFacts(field as FormField & { kind: "price" }, params),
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
  select: (field, params) =>
    selectBox(field as FormField & { kind: "select" }, params),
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

/** The box of one field, in the section that the field names. */
const fieldBox = (field: FormField, params?: CopyParams): AnyFieldBox => {
  const build = OTHER_BOXES[field.kind];
  return {
    ...(build === undefined ? textBox : build)(
      field as FormField & { kind: TextKind },
      mergedParams(field, params),
    ),
    ...definedProperties({ section: field.section, visible: field.visible }),
  };
};

/** The boxes of every field, in declaration order. */
export const fieldsToBoxes = <const Fields extends readonly FormField[]>(
  fields: Fields,
  params?: CopyParams,
): FieldBoxes<Fields> =>
  fields.map((field) => fieldBox(field, params)) as FieldBoxes<Fields>;

/** The per-request form of one field declaration. */
export const fieldsForm = <const Fields extends readonly FormField[]>(
  fields: Fields,
) => defineFieldsForm(() => fieldsToBoxes(fields));

/** The per-request form of one field declaration with a slug box after the
 *  first box. */
export const fieldsFormWithSlug = <
  const First extends FormField,
  const Rest extends readonly FormField[],
  const Slug extends InputField<"slug"> = Omit<InputField<"slug">, "visible">,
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
