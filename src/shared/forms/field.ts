// effects: pure
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { firstOf } from "#shared/required-value.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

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
  autocomplete?: string;
  autofocus?: boolean;
  /** Trusted template HTML rendered immediately before the field's label. */
  beforeHtml?: string;
  checkedValues?: never;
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
  rows?: never;
  secret?: never;
  section?: TSection;
  step?: never;
  title?: string;
  type: TType;
  validate?: (value: string) => string | null;
  /** A false value omits the control from the form and its validated values. */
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
    /** A lookup must accept identifiers from before the input limit. */
    lookup?: true;
    /** Keep submitted whitespace verbatim instead of trimming. */
    raw?: true;
    /** Numeric step increment for number inputs. */
    step?: string;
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
    /** Visible row height when declared explicitly. */
    rows?: number;
  }
>;

export type ChoiceField<
  TType extends "select" | "radio" | "checkbox-group",
  TValue extends string = string,
  TName extends string = string,
  TSection extends string = string,
> = TType extends FieldType
  ? FieldWithProperties<
      TType,
      TName,
      TSection,
      {
        options: ChoiceOptions<TValue>;
        parse?: TType extends "select" ? (value: string) => TValue : never;
      }
    >
  : never;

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

/** A secret has its own parser. It cannot supply a default or a preview. */
type SecretControl<Box> = Omit<Box, "secret"> & {
  defaultValue?: never;
  disabled?: never;
  markdown?: never;
  max?: never;
  min?: never;
  parse?: never;
  raw?: never;
  secret: true;
  step?: never;
};

/** A field's `type` controls exactly which properties it can carry. */
export type Field<
  TName extends string = string,
  TSection extends string = string,
> =
  | InputField<TName, TSection>
  | TextareaField<TName, TSection>
  | SecretControl<InputField<TName, TSection> & { type: "password" }>
  | SecretControl<TextareaField<TName, TSection>>
  | ChoiceField<"select", string, TName, TSection>
  | ChoiceField<"radio", string, TName, TSection>
  | ChoiceField<"checkbox-group", string, TName, TSection>
  | DirectField<
      "checkbox",
      { checkedValues?: readonly ["true", ...string[]]; labelClass?: string },
      TName,
      TSection
    >
  | DirectField<
      "file",
      { accept?: string; defaultValue?: never },
      TName,
      TSection
    >;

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
  if (field.type === "text" && field.lookup) return field.maxlength;
  return FREE_TEXT_INPUT_TYPES.includes(field.type)
    ? Math.min(field.maxlength ?? MAX_INPUT_LENGTH, MAX_INPUT_LENGTH)
    : field.maxlength;
};

/** Copy only the defined entries from a partial object. */
export const definedProperties = <T extends Record<string, unknown>>(
  properties: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } =>
  Object.fromEntries(
    Object.entries(properties).filter(([, value]) => value !== undefined),
  ) as { [K in keyof T]?: Exclude<T[K], undefined> };

/** An unlabelled hidden field (with optional extra constraints). */
export const hiddenField = <
  const TName extends string,
  const TExtra extends Omit<
    Partial<InputField<TName>>,
    "label" | "name" | "type"
  > = Record<never, never>,
>(
  name: TName,
  extra: TExtra = {} as TExtra,
): {
  readonly label: "";
  readonly name: TName;
  readonly type: "hidden";
} & TExtra => ({
  label: "",
  name,
  type: "hidden",
  ...extra,
});

/** A required single-line text field with its missing-value message. */
export const requiredTextField = <const TName extends string>(
  name: TName,
  label: string,
  requiredMessage: string,
) => ({ label, name, required: true, requiredMessage, type: "text" }) as const;

/** Build choice options where each option's label matches its value. */
export const valueOptions = <const TValue extends string>([
  first,
  ...rest
]: readonly [TValue, ...TValue[]]): ChoiceOptions<TValue> => [
  { label: first, value: first },
  ...rest.map((value) => ({ label: value, value })),
];

/** A required positive-integer hidden field with one error message. */
export const requiredPositiveIntField = <const TName extends string>(
  name: TName,
  message: string,
) =>
  hiddenField(name, {
    invalidMessage: message,
    parse: parsePositiveInt,
    required: true as const,
    requiredMessage: message,
  });
