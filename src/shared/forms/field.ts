// effects: pure
import type { CappedText } from "#shared/forms/text-cap.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { firstOf } from "#shared/required-value.ts";

/** One value offered by a select or checkbox group. */
export interface FieldOption<TValue extends string = string> {
  hint?: string;
  label: string;
  value: TValue;
}

export type ChoiceOptions<TValue extends string = string> = readonly [
  FieldOption<TValue>,
  ...FieldOption<TValue>[],
];

interface ChoiceOptionRule {
  invalid: (value: string) => boolean;
  message: (label: string) => string;
}

const makeRequiredOptions =
  (rule?: ChoiceOptionRule) =>
  <TValue extends string>(
    label: string,
    options: readonly FieldOption<TValue>[],
  ): ChoiceOptions<TValue> => {
    const checked: ChoiceOptions<TValue> = firstOf(
      options,
      `${label} must define at least one option`,
    );
    if (rule?.invalid && checked.some(({ value }) => rule.invalid(value))) {
      throw new Error(rule.message(label));
    }
    return checked;
  };

export const requireChoiceOptions = makeRequiredOptions();
export const requireCheckboxOptions = makeRequiredOptions({
  invalid: (value) =>
    value !== value.trim() || value === "" || value.includes(","),
  message: (label) =>
    `${label} checkbox option values must be trimmed, non-empty, and contain no commas`,
});

export type FieldType =
  | InputFieldType
  | "textarea"
  | "select"
  | "radio"
  | "checkbox"
  | "checkbox-group"
  | "file";

export type InputFieldType =
  | "text"
  | "number"
  | "email"
  | "url"
  | "password"
  | "date"
  | "datetime"
  | "datetime-local"
  | "money"
  | "hidden";

/** An either/or pair with another control, declared as data. While this
 *  field holds, the paired-controls script disables the counterpart. It
 *  shows the refusal that explains the boundary beside it. */
export type ExclusivePair = { other: string; why: string };

interface FieldBase<
  TType extends FieldType,
  TName extends string,
  TSection extends string,
> {
  accept?: never;
  allowUnknown?: never;
  autocomplete?: string;
  autofocus?: boolean;
  /** Trusted template HTML rendered immediately before the field's label. */
  beforeHtml?: string;
  /** The value the box draws when nothing else fills it. It is never a
   *  value for a blank submission: mark the box `required` to refuse one. */
  defaultValue?: string;
  /** The either/or pair this control belongs to, rendered as the
   *  `data-exclusive-*` attributes the client script reads. */
  exclusive?: ExclusivePair | undefined;
  hint?: string;
  /** Draw the plain hint above the control, directly under the label. The
   *  HTML hint stays below the control. */
  hintFirst?: boolean;
  hintHtml?: string;
  id?: string;
  inputmode?: string;
  invalidMessage?: string;
  label: string;
  labelClass?: never;
  /** Trusted template HTML rendered immediately after the field's label text,
   *  inside the same <label> (a link beside the label, for example). */
  labelSuffixHtml?: string;
  markdown?: never;
  max?: number;
  maxlength?: number;
  min?: number;
  minlength?: number;
  name: TName;
  options?: never;
  parse?: (value: string) => string | number | null;
  pattern?: string;
  placeholder?: string;
  publicLinkPath?: (value: string) => string;
  raw?: never;
  required?: boolean;
  requiredMessage?: string;
  secret?: never;
  section?: TSection;
  title?: string;
  type: TType;
  validate?: (value: string) => string | null;
  /** Excludes the field from rendering without removing it from validation. */
  visible?: boolean;
}

export type InputField<
  TName extends string = string,
  TSection extends string = string,
> = FieldWithProperties<
  InputFieldType,
  TName,
  TSection,
  {
    /** Keep submitted whitespace verbatim instead of trimming. */
    raw?: true;
    /** Masked secret field: sentinel bypasses caps and yields SecretFieldResult. */
    secret?: true;
  }
>;

type FieldWithProperties<
  TType extends FieldType,
  TName extends string = string,
  TSection extends string = string,
  TProperties extends object = object,
> = Omit<FieldBase<TType, TName, TSection>, keyof TProperties> & TProperties;

export type TextareaField<
  TName extends string = string,
  TSection extends string = string,
> = FieldWithProperties<
  "textarea",
  TName,
  TSection,
  {
    /** Draw the box greyed out and inert. It still shows its value, but it
     *  sends nothing. */
    disabled?: boolean;
    /** Marks this as markdown-authored, enabling the in-editor preview link. */
    markdown?: boolean;
    /** Masked secret textarea: sentinel bypasses caps and yields SecretFieldResult. */
    secret?: true;
  }
>;

export type ChoiceField<
  TType extends "select" | "radio" | "checkbox-group",
  TValue extends string = string,
  TName extends string = string,
  TSection extends string = string,
> = TType extends "select"
  ? FieldWithProperties<
      "select",
      TName,
      TSection,
      {
        /** Allow submitted values outside `options` to reach the caller unchanged. */
        allowUnknown?: true;
        options: ChoiceOptions<TValue>;
        parse?: never;
      }
    >
  : FieldWithProperties<
      TType,
      TName,
      TSection,
      { options: ChoiceOptions<TValue>; parse?: never }
    >;

type DirectField<
  TType extends "checkbox" | "file",
  TProperties extends object,
  TName extends string = string,
  TSection extends string = string,
> = FieldWithProperties<
  TType,
  TName,
  TSection,
  TProperties & { parse?: never; validate?: never }
>;

export type CheckboxField<
  TName extends string = string,
  TSection extends string = string,
> = DirectField<"checkbox", { labelClass?: string }, TName, TSection>;

type FileField<
  TName extends string = string,
  TSection extends string = string,
> = DirectField<
  "file",
  { accept?: string; defaultValue?: never },
  TName,
  TSection
>;

/** A field's `type` controls exactly which properties it can carry. */
export type Field<
  TName extends string = string,
  TSection extends string = string,
> =
  | InputField<TName, TSection>
  | TextareaField<TName, TSection>
  | ChoiceField<"select", string, TName, TSection>
  | ChoiceField<"radio", string, TName, TSection>
  | ChoiceField<"checkbox-group", string, TName, TSection>
  | CheckboxField<TName, TSection>
  | FileField<TName, TSection>;

/** Inputs that take free text entered fresh. Nothing else bounds their
 *  length, so they answer to the default input limit. The other input types
 *  (number, money, date, datetime) parse what they accept and already reject
 *  unusable values, and a browser ignores maxlength on them anyway. Passwords
 *  are excluded. A login or current-password control must accept a credential
 *  of any length an older site let its owner set. Capping it locks that owner
 *  out. Fields that CHOOSE a new password declare their own maxlength. */
const FREE_TEXT_INPUT_TYPES: readonly string[] = ["text", "email", "url"];

/** Text inputs obey the fixed ceiling. Textareas can declare a larger content budget. */
export const effectiveMaxLength = (field: Field): number | undefined => {
  if (field.type === "textarea") {
    return field.maxlength ?? MAX_TEXTAREA_LENGTH;
  }
  return FREE_TEXT_INPUT_TYPES.includes(field.type)
    ? Math.min(field.maxlength ?? MAX_INPUT_LENGTH, MAX_INPUT_LENGTH)
    : field.maxlength;
};

/** One optional field property, or nothing when left undefined. */
export const whenDefined = <Key extends string, Value>(
  key: Key,
  value: Value | undefined,
): Partial<Record<Key, Value>> =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<Key, Value>>;

/** The text of one box with the box's cap and label. A box with no cap
 *  gives no entry. */
export const cappedBoxText = (
  field: Field,
  text: string,
): readonly CappedText[] => {
  const max = effectiveMaxLength(field);
  if (max === undefined) return [];
  return [{ label: field.label, max, text }];
};
