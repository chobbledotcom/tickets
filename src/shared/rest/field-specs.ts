// effects: pure
/**
 * One declaration of a record's writable fields. The declaration is a list,
 * so the form order and the refusal order are the list order. Each field
 * names its kind. The stored row and the write input derive here. The facts
 * of each kind are one entry of `FIELD_KINDS`. The table columns and the form
 * boxes derive in their own layers, each from a table keyed by the kind. A
 * new kind that one table forgets is a compile error.
 */

import { requiredMapValue } from "#fp";
import type { SiteFeature } from "#shared/admin-features.ts";
import { columnName, type SnakeWord } from "#shared/column-names.ts";
import { definedValuesBy } from "#shared/defined-values.ts";
import type { StoredValue } from "#shared/rest/field-kinds.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/** The kinds of field a record can declare. */
/* jscpd:ignore-start -- declarative field kind union */
export type FieldKind =
  | "contactFields"
  | "count"
  | "date"
  | "datetime"
  | "dayPrices"
  | "durationDays"
  | "listingType"
  | "name"
  | "optionalCount"
  | "optionalDatetime"
  | "optionalUrl"
  | "price"
  | "privateText"
  | "questionAnswerLevel"
  | "questionDisplayType"
  | "rating"
  | "recurringInterval"
  | "sealedText"
  | "select"
  | "switch"
  | "text"
  | "weekdays";
/* jscpd:ignore-end */

/** The site features that a field can need. With the feature off, every
 *  write refuses the field. */
export const FIELD_FEATURES = [
  "attributes",
  "builder",
  "categories",
  "logistics",
  "subscriptions",
] as const satisfies readonly SiteFeature[];

export type Feature = (typeof FIELD_FEATURES)[number];

/** The writers that a field can be locked against. `nonOwner` is every
 *  writer below the owner. */
export type Lock = "demo" | "editor" | "nonOwner";

/** Why one write cannot set a field. */
export type ClosedReason = Feature | Lock;

/** The facts about one write that decide which fields it can set. */
export type WriteAccess = {
  readonly features: Readonly<Record<Feature, boolean>>;
  readonly locks: Readonly<Record<Lock, boolean>>;
};

/** One choice a select field offers. `label` names a catalog entry. An optional
 *  `feature` hides the choice on forms while that feature is off (preserving
 *  a stored choice on edits). */
export type SelectChoice = {
  readonly feature?: SiteFeature;
  readonly label: string;
  readonly value: string;
};

/** Properties shared across every field kind. */
type BaseFieldSpec = {
  /** The browser fill hint of the form box. */
  readonly autocomplete?: "off";
  /** Focus the form box when the page opens. */
  readonly autofocus?: true;
  /** Extra interpolation values merged when translating this field's copy. */
  readonly copyParams?: Record<string, unknown>;
  readonly feature?: Feature;
  readonly header?: string;
  readonly hint?: string;
  /** Draw the hint above the form box, not below it. */
  readonly hintFirst?: true;
  /** Trusted HTML shown as the field's hint. */
  readonly hintHtml?: string;
  /** Literal text shown before the translated `hint`. */
  readonly hintPrefix?: string;
  readonly key: string;
  /** A field with a length cap keeps it, because the length refusal names
   *  the field by it. */
  readonly label?: string;
  readonly lockedFor?: readonly Lock[];
  /** The parse of the form box, for a value that is not the kind's own. */
  readonly parse?: (value: string) => string | number | null;
  /** HTML input validation pattern. */
  readonly pattern?: string;
  readonly placeholder?: string;
  /** Whether the form box refuses a blank value. Absent means that it is
   *  required unless the field declares a default. */
  readonly required?: boolean;
  /** The catalog key of the refusal for a blank required box. */
  readonly requiredMessageKey?: string;
  /** The catalog key of the legend of the fieldset that holds the box. A
   *  form whose fields name sections draws one fieldset for each. */
  readonly section?: string;
  /** The catalog key of the HTML `title` hint for pattern validation. */
  readonly title?: string;
  /** The check of the form box, for a value that is not the kind's own. */
  readonly validate?: (value: string) => string | null;
  /** Excludes the box from rendering without removing it from validation. */
  readonly visible?: boolean;
};

/** Kind-specific options discriminated on `kind`. */
type TextFieldOptions = {
  readonly default?: string;
  /** Append the shared Markdown formatting help link as the field's HTML hint. */
  readonly formattingHelp?: true;
  /** HTML input type override when a text kind renders a specialised box. */
  readonly inputType?: "url";
  /** Set on a text field that holds Markdown. A JSON write keeps the
   *  indentation of the text, because four spaces start a code block. Its
   *  form box is a text area. */
  readonly markdown?: true;
  /** The length cap of a text field, in place of the cap of its kind. */
  readonly maxLength?: number;
  /** Render a plain text field as a textarea rather than a single-line input. */
  readonly multiline?: true;
};

type VariantFor<Kind extends FieldKind> = Kind extends
  | "name"
  | "privateText"
  | "sealedText"
  | "text"
  ? TextFieldOptions & { readonly kind: Kind }
  : Kind extends "select"
    ? {
        /** The choices a select field offers. Each label names a catalog entry. */
        readonly choices: readonly SelectChoice[];
        readonly default?: string;
        /** The catalog key of the refusal for a value the select does not offer. */
        readonly invalidMessageKey?: string;
        readonly kind: "select";
      }
    : Kind extends "switch"
      ? {
          readonly default?: boolean;
          /** The other field's key and the catalog key of the refusal that explains
           *  the boundary. Rendered as the `data-exclusive-*` pair. */
          readonly exclusive?: {
            readonly other: string;
            readonly why: string;
          };
          readonly kind: "switch";
          /** The catalog key of the group's legend. A switch without one keeps its
           *  label on the option. */
          readonly legendLabel?: string;
          /** The catalog key of the option a switch's box offers. */
          readonly optionLabel?: string;
        }
      : Kind extends "count"
        ? {
            readonly default?: number;
            readonly kind: "count";
            /** The largest whole number the field accepts. */
            readonly max?: number;
            readonly min?: 0 | 1;
          }
        : Kind extends "optionalCount"
          ? {
              readonly kind: "optionalCount";
              /** The largest whole number the field accepts. */
              readonly max?: number;
            }
          : Kind extends "optionalUrl"
            ? {
                readonly kind: "optionalUrl";
                readonly maxLength?: number;
              }
            : Kind extends "price"
              ? {
                  readonly default?: number | string;
                  readonly kind: "price";
                }
              : Kind extends "durationDays"
                ? {
                    readonly default?: number;
                    readonly kind: "durationDays";
                  }
                : Kind extends "weekdays"
                  ? {
                      readonly default?: readonly string[];
                      readonly kind: "weekdays";
                    }
                  : Kind extends
                        | "contactFields"
                        | "listingType"
                        | "recurringInterval"
                    ? {
                        readonly default?: string;
                        readonly kind: Kind;
                      }
                    : { readonly kind: Kind };

/** One declared field. `key` is its form box name and its write input key.
 *  Its column and its API key are the snake_case of `key`. `header`,
 *  `label`, `hint`, and `placeholder` name catalog entries: the list column
 *  header and the form box texts. A record with its own form leaves them
 *  out. `hintPrefix` is literal text before the translated hint.
 *  `default` is the stored value a create gets when it gives none. `feature`
 *  names the site feature the field needs. `lockedFor` names the writers that
 *  cannot set it. Each create must supply a `required` field. */
export type FieldSpec = BaseFieldSpec & VariantFor<FieldKind>;

export type FieldSpecs = readonly FieldSpec[];

/** The access rule of one write key: the feature it needs and the writers
 *  it is locked for. A declared field carries one. So does a body key that
 *  links other records and is not a column. */
export type KeyAccess = Pick<BaseFieldSpec, "feature" | "key" | "lockedFor">;

/** The kinds the shared form can render as a box. */
export type FormFieldKind =
  | "contactFields"
  | "count"
  | "date"
  | "datetime"
  | "durationDays"
  | "listingType"
  | "name"
  | "optionalCount"
  | "optionalDatetime"
  | "optionalUrl"
  | "price"
  | "privateText"
  | "rating"
  | "recurringInterval"
  | "sealedText"
  | "select"
  | "switch"
  | "text"
  | "weekdays";

/** A declared field with the facts its form box reads. */
export type FormField = Extract<FieldSpec, { readonly kind: FormFieldKind }> & {
  readonly label: string;
};

/** The kinds the shared form and the shared list can show. */
export type ShownKind = Extract<FormFieldKind, "date" | "name" | "sealedText">;

/** A field the shared form and the shared list show, with the list header. */
export type ShownField = Extract<FormField, { readonly kind: ShownKind }> & {
  readonly header: string;
};

/** The value each kind carries into a write: a date is checked first. */
type InputValue = Omit<StoredValue, "date"> & { date: DateString };

type FieldValueOf<
  Each extends FieldSpec,
  Values extends Record<FieldKind, unknown>,
> = Each extends {
  readonly kind: "select";
  readonly choices: readonly { readonly value: infer Value }[];
}
  ? Value
  : Values[Each["kind"]];

/** One value per field of the union, keyed by input name. `Values` names
 *  the value each kind gives. */
export type ByInputKey<
  Field extends FieldSpec,
  Values extends Record<FieldKind, unknown>,
> = { [Each in Field as Each["key"]]: FieldValueOf<Each, Values> };

/** The stored value of every declared field, keyed by its row field. */
export type FieldsStored<Fields extends FieldSpecs> = ByInputKey<
  Fields[number],
  StoredValue
>;

/** The write input the fields declare, keyed in camelCase. */
export type FieldsInput<Fields extends FieldSpecs> = ByInputKey<
  Fields[number],
  InputValue
>;

/** The write input the fields declare, each field optional. A write that
 *  leaves a field out keeps its stored value or takes its column default. */
export type OptionalFieldsInput<Fields extends FieldSpecs> = {
  [Key in keyof FieldsInput<Fields>]?: FieldsInput<Fields>[Key] | undefined;
};

/** Why one write cannot set the field. Null means the write can set it. */
const closedReasonOrNull =
  (access: WriteAccess) =>
  (field: KeyAccess): ClosedReason | null => {
    if (field.feature !== undefined && !access.features[field.feature]) {
      return field.feature;
    }
    return field.lockedFor?.find((lock) => access.locks[lock]) ?? null;
  };

/** The fields that one write cannot set, keyed by field name, with the
 *  reason. */
export type ClosedFields = ReadonlyMap<string, ClosedReason>;

/** The fields that one write cannot set. */
export const closedFields = (
  fields: readonly KeyAccess[],
  access: WriteAccess,
): ClosedFields =>
  new Map(
    fields.flatMap((field) => {
      const reason = closedReasonOrNull(access)(field);
      return reason === null ? [] : [[field.key, reason] as const];
    }),
  );

/** The API keys whose feature is off. An API answer leaves these keys
 *  out. */
export const featureClosedKeys = (
  fields: readonly KeyAccess[],
  features: WriteAccess["features"],
): string[] =>
  fields.flatMap((field) =>
    field.feature !== undefined && !features[field.feature]
      ? [columnName(field.key)]
      : [],
  );

/** The closed fields keyed by API key, for a refusal that names the key a
 *  JSON body sent. */
export const apiClosedFields = (closed: ClosedFields): ClosedFields =>
  new Map([...closed].map(([key, reason]) => [columnName(key), reason]));

/** The refusal for a closed field that a JSON body or a transfer supplies. */
const CLOSED_REFUSALS: Record<ClosedReason, (key: string) => string> = {
  attributes: (key) => `${key} needs attributes turned on`,
  builder: (key) => `${key} needs site building turned on`,
  categories: (key) => `${key} needs categories turned on`,
  demo: (key) => `${key} cannot be set in the demo`,
  editor: (key) => `editors cannot set ${key}`,
  logistics: (key) => `${key} needs logistics turned on`,
  nonOwner: (key) => `${key} is owner-only`,
  subscriptions: (key) => `${key} needs subscriptions turned on`,
};

/** The refusal for the first closed field that the values supply. Null
 *  means the values supply no closed field. */
export const closedFieldErrorOrNull = (
  closed: ClosedFields,
  suppliedKeys: readonly string[],
): string | null => {
  const key = suppliedKeys.find((each) => closed.has(each));
  return key === undefined
    ? null
    : CLOSED_REFUSALS[requiredMapValue(closed, key)](key);
};

/** The declared default of a field, when its kind declares one. */
export const declaredDefault = (field: FieldSpec): unknown =>
  "default" in field ? field.default : undefined;

/** The declared field of one key. A caller names a key of its own list. */
export const fieldOfKey = <
  const Fields extends FieldSpecs,
  Key extends Fields[number]["key"],
>(
  fields: Fields,
  key: Key,
): Extract<Fields[number], { key: Key }> => {
  const field = fields.find((each) => each.key === key);
  if (field === undefined) throw new Error(`No declared field ${key}`);
  // The field found by its key is the one the key names.
  return field as Extract<Fields[number], { key: Key }>;
};

/** One value per declared field, keyed by its field name. */
export const byFieldKey = <const Fields extends FieldSpecs, Value>(
  fields: Fields,
  build: (field: Fields[number]) => Value,
): Record<Fields[number]["key"], Value> =>
  // Each declared key holds the value built from its own field.
  Object.fromEntries(
    fields.map((field: Fields[number]) => [field.key, build(field)]),
  ) as Record<Fields[number]["key"], Value>;

/** The value that `valueFor` gives each declared field, keyed by its field
 *  name. A field whose value is undefined adds no key. */
export const definedByFieldKey = <const Fields extends FieldSpecs>(
  fields: Fields,
  valueFor: (field: Fields[number]) => unknown,
): Record<string, unknown> =>
  definedValuesBy(fields, (field) => field.key, valueFor);

/** One value per declared field, keyed by its column. `Values` names the
 *  value each kind gives. A field of a `Skipped` kind has no key. */
export type ByColumn<
  Fields extends FieldSpecs,
  Values extends Record<FieldKind, unknown>,
  Skipped extends FieldKind = never,
> = {
  [Field in Fields[number] as Field["kind"] extends Skipped
    ? never
    : SnakeWord<Field["key"]>]: Values[Field["kind"]];
};
