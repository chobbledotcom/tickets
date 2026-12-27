// effects: pure
/** Static form-box tables and derived box types for `record-fields.ts`. */

import type { RecurringIntervalChoice } from "#features/subscriptions/plan.ts";
import { t } from "#i18n";
import type { AdminFeatureKey } from "#shared/admin-features.ts";
import type {
  ChoiceField,
  InputField,
  TextareaField,
} from "#shared/forms/field.ts";
import type { FormField, FormFieldKind } from "#shared/rest/field-specs.ts";
import { MAX_RATING } from "#shared/validation/rating.ts";
import {
  validateDate,
  validateDatetime,
  wholeNumberCheck,
} from "#templates/fields/validators.ts";
import { type ListingType, MAX_DURATION_DAYS } from "#types";

/** Interpolation parameters passed to `t(...)` when building boxes. */
export type CopyParams = Record<string, unknown>;

/** Feature flags and current values used to hide feature-gated select choices
 *  while preserving a stored choice on edits. */
export type ChoiceFilter = {
  readonly features?: Readonly<Partial<Record<AdminFeatureKey, boolean>>>;
  readonly values?: Readonly<
    Record<string, string | number | null | undefined>
  >;
};

export type TextKind = Exclude<
  FormFieldKind,
  | "contactFields"
  | "listingType"
  | "recurringInterval"
  | "select"
  | "switch"
  | "weekdays"
>;

/* jscpd:ignore-start -- static data, not code */
export const BOX_TYPES = {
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

export const BOX_RULES: Record<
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
export const OPTIONAL_TEXT_KINDS: readonly TextKind[] = [
  "datetime",
  "optionalDatetime",
  "privateText",
];

export type TextBox<
  Key extends string,
  Type extends InputField["type"] = (typeof BOX_TYPES)[TextKind],
  Section extends string = string,
> = InputField<Key, Section> & { readonly type: Type };

export type FreeTextBox<Key extends string, Section extends string> =
  | TextBox<Key, InputField["type"], Section>
  | TextareaField<Key, Section>;

type SectionOf<Spec> = Spec extends {
  readonly section: infer S extends string;
}
  ? S
  : string;

type WithSection<Box, Spec> = Spec extends {
  readonly section: infer S extends string;
}
  ? Box & { readonly section: S }
  : Box;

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

export type FieldBox<Spec extends FormField> = Spec extends unknown
  ? WithSection<
      KindBoxMap<Spec["key"], SectionOf<Spec>, Spec>[Spec["kind"]],
      Spec
    >
  : never;

export type AnyFieldBox =
  | ChoiceField<"checkbox-group">
  | ChoiceField<"select">
  | FreeTextBox<string, string>;

/** The box of each field, keyed by its own kind and section. */
export type FieldBoxes<Fields extends readonly FormField[]> = {
  readonly [Index in keyof Fields]: FieldBox<Fields[Index]>;
};
