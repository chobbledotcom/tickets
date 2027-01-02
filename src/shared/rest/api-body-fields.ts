// effects: pure
/** The schema pieces the admin API write bodies share. A field is declared
 *  once as its create view and its update view. Each view carries the wire
 *  message its route answers. Valibot names a missing object key itself, so
 *  parseApiBody fills every declared key in before it parses. */

import { mapValues } from "@std/collections/map-values";
import * as v from "valibot";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { normalizedSlugSchema } from "#shared/slug.ts";
import {
  type DateString,
  parseDateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { positiveIntegerSchema } from "#shared/validation/number.ts";
import {
  cleanedTextSchema,
  requiredTextSchema,
} from "#shared/validation/string.ts";

/** One field's two views: the complete value a create takes, and the value an
 *  update takes. An update view is optional, so an absent key keeps the stored
 *  value.
 *
 *  @unread-fields dynamic-read: fieldViews reads the create or update view by
 *  key when it assembles a body. */
export type BodyField = {
  create: v.GenericSchema;
  update: v.GenericSchema;
};

/** A valibot refusal message: plain text or a per-issue builder. */
export type FieldMessage = v.ErrorMessage<v.BaseIssue<unknown>>;

/** The wire body one schema accepts: the type a caller sends. */
export type ApiBody<Schema extends v.GenericSchema> = v.InferInput<Schema>;

/** One field's message: the required message when the key is absent, and the
 *  refused message otherwise. */
export const issueMessage =
  (requiredMessage: string, refusedMessage: string) =>
  (issue: v.BaseIssue<unknown>): string =>
    issue.received === "undefined" ? requiredMessage : refusedMessage;

const fieldTypeMessage = (
  field: string,
  kind: string,
  requiredMessage: string,
) => issueMessage(requiredMessage, `${field} must be a ${kind}`);

/** The message for a date field: a missing value is required. Any other
 *  refusal is the field's invalid-value message. */
const dateMessage = (field: string) =>
  issueMessage(`${field} is required`, `${field} has an invalid value`);

/** The message for a picklist field: a missing value is required. Any other
 *  refusal answers the rule's own message. */
const picklistMessage = (field: string, refusedMessage: string) =>
  issueMessage(`${field} is required`, refusedMessage);

/** One view for both a create and an update. */
export const sameViews = <View>(view: View) => ({ create: view, update: view });

export type FieldPair<Create, Update = Create> = {
  create: Create;
  update: Update;
};

type OptionalValueSchema<T> = v.OptionalSchema<v.GenericSchema<T>, undefined>;

/** An optional list of positive integer ids. A non-array answers the label's
 *  own message. A bad entry fails closed rather than being dropped. */
export const idListField = (
  label: string,
  arrayMessage = `${label} must be an array`,
  entryMessage = `${label} must contain only positive integer ids`,
): FieldPair<OptionalValueSchema<number[]>> =>
  sameViews(
    v.optional(v.array(positiveIntegerSchema(entryMessage), arrayMessage)),
  );

/** Text without the white space around it. */
export const trimText = (text: string): string => text.trim();

/** One required text field's two views. A create stores the text that its
 *  clean gives, then requires text. An empty result answers `emptyMessage`,
 *  which defaults to the required message. An update leaves emptiness to
 *  the mapper. */
export const textField = (
  field: string,
  requiredMessage = `${field} is required`,
  clean: (text: string) => string = trimText,
  emptyMessage = requiredMessage,
): FieldPair<v.GenericSchema<string>> => ({
  create: cleanedTextSchema(
    fieldTypeMessage(field, "string", requiredMessage),
    clean,
    emptyMessage,
  ),
  update: v.string(`${field} must be a string`),
});

/** A required text field where any value that is not text answers the caller's
 *  message. The image file fields use it. */
export const nonEmptyTextField = (
  _field: string,
  message: string,
): v.GenericSchema<string> => requiredTextSchema(message);

const isRealDate = (value: string): boolean => parseDateString(value) !== null;

const brandDate = (field: string) =>
  v.transform(
    (value: string): DateString => parseDateStringOrThrow(value, field),
  );

/** A real calendar date (`YYYY-MM-DD`), trimmed, validated, and branded as
 *  `DateString` on both create and update. */
export const dateField = (
  field: string,
): FieldPair<v.GenericSchema<string, DateString>> => {
  const invalid = `${field} has an invalid value`;
  const day = v.check(isRealDate, invalid);
  return {
    create: v.pipe(
      v.string(dateMessage(field)),
      v.trim(),
      v.nonEmpty(`${field} is required`),
      day,
      brandDate(field),
    ),
    update: v.pipe(v.string(invalid), v.trim(), day, brandDate(field)),
  };
};

/** A required normalized URL slug for resources whose create body supplies one. */
export const slugField = (): FieldPair<v.GenericSchema<string>> => ({
  create: normalizedSlugSchema(
    fieldTypeMessage("slug", "string", "Slug is required"),
  ),
  update: normalizedSlugSchema("slug must be a string"),
});

/** A required picklist. The create view answers "is required" for a missing
 *  value, and the rule's own message for any other refusal. The update view
 *  accepts an absent key. */
export const picklistField = <const Options extends readonly string[]>(
  field: string,
  options: Options,
  refusedMessage: string,
): FieldPair<
  v.GenericSchema<Options[number]>,
  OptionalValueSchema<Options[number]>
> => ({
  create: v.picklist(options, picklistMessage(field, refusedMessage)),
  update: v.optional(v.picklist(options, refusedMessage)),
});

/** The declared entries of an object schema, or null for any other schema. */
export const objectEntries = (
  schema: v.GenericSchema,
): Record<string, v.GenericSchema> | null => {
  if (!("entries" in schema)) return null;
  // A valibot object schema carries its entries as a record of schemas.
  return schema.entries as Record<string, v.GenericSchema>;
};

/** One view of every field, such as `create` for the complete body or
 *  `update` for the body an update takes. */
export const fieldViews = <
  View extends string,
  Fields extends Record<string, Readonly<Record<View, v.GenericSchema>>>,
>(
  fields: Fields,
  view: View,
): { [Key in keyof Fields]: Fields[Key][View] } =>
  Object.fromEntries(
    Object.entries(fields).map(([key, field]) => [key, field[view]]),
  ) as { [Key in keyof Fields]: Fields[Key][View] };

/** The entries one verb's object schema carries: every field's view for that
 *  verb, plus the fields only that verb carries. */
type ViewEntries<
  Fields extends Record<string, BodyField>,
  View extends keyof BodyField,
  Only extends Record<string, v.GenericSchema>,
> = { [Key in keyof Fields]: Fields[Key][View] } & Only;

/** The keys whose entry schema marks the property optional. */
type OptionalEntryKeys<Entries extends Record<string, v.GenericSchema>> = {
  [Key in keyof Entries]: Entries[Key] extends v.OptionalSchema<
    v.GenericSchema,
    undefined
  >
    ? Key
    : never;
}[keyof Entries];

/** The input or output value of one entry schema. */
type SchemaSide<
  Schema extends v.GenericSchema,
  Side extends "input" | "output",
> = Side extends "input" ? v.InferInput<Schema> : v.InferOutput<Schema>;

/** Object shape of `Entries` for one side, preserving optional keys without
 *  exporting the nested valibot `ObjectSchema` AST to every consumer. */
type EntriesShape<
  Entries extends Record<string, v.GenericSchema>,
  Side extends "input" | "output",
> = {
  [Key in Exclude<keyof Entries, OptionalEntryKeys<Entries>>]: SchemaSide<
    Entries[Key],
    Side
  >;
} & {
  [Key in OptionalEntryKeys<Entries>]?: SchemaSide<Entries[Key], Side>;
};

type ObjectBodySide<
  Entries extends Record<string, v.GenericSchema>,
  Side extends "input" | "output",
  Mode extends "exact" | "idRow" | "partial",
> = Mode extends "partial"
  ? { [Key in keyof Entries]?: SchemaSide<Entries[Key], Side> | undefined }
  : Mode extends "idRow"
    ? EntriesShape<Entries, Side> & { id: number; [key: string]: unknown }
    : EntriesShape<Entries, Side>;

type ObjectBodySchema<
  Entries extends Record<string, v.GenericSchema>,
  Mode extends "exact" | "idRow" | "partial" = "exact",
> = v.GenericSchema<
  ObjectBodySide<Entries, "input", Mode>,
  ObjectBodySide<Entries, "output", Mode>
> & {
  /** Declared object entries, kept flat so callers do not expand the nested
   *  valibot schema AST. */
  readonly entries: Readonly<Record<string, v.GenericSchema>>;
};

const optionalUpdateField = (schema: v.GenericSchema): v.GenericSchema =>
  schema.type === "optional" ? schema : v.optional(schema);

/** One resource's create and update bodies, from one field declaration. The
 *  update view makes every field optional, so an absent key keeps the stored
 *  value. A field only one verb carries goes in `createOnly` or `updateOnly`. */
export const apiBodyPair = <
  const Fields extends Record<string, BodyField>,
  const CreateOnly extends Record<string, v.GenericSchema> = Record<
    never,
    never
  >,
  const UpdateOnly extends Record<string, v.GenericSchema> = Record<
    never,
    never
  >,
>(
  fields: Fields,
  extra: { createOnly?: CreateOnly; updateOnly?: UpdateOnly } = {},
): FieldPair<
  ObjectBodySchema<ViewEntries<Fields, "create", CreateOnly>>,
  ObjectBodySchema<ViewEntries<Fields, "update", UpdateOnly>, "partial">
> => {
  const createEntries = {
    ...fieldViews(fields, "create"),
    ...(extra.createOnly ?? ({} as CreateOnly)),
  };
  const updateEntries = {
    ...fieldViews(fields, "update"),
    ...(extra.updateOnly ?? ({} as UpdateOnly)),
  };
  return {
    create: v.strictObject(createEntries) as ObjectBodySchema<
      ViewEntries<Fields, "create", CreateOnly>
    >,
    update: v.strictObject(
      mapValues(updateEntries, optionalUpdateField),
    ) as ObjectBodySchema<ViewEntries<Fields, "update", UpdateOnly>, "partial">,
  };
};

/** Parse one write body with the schema the resource table declares, so the
 *  server, the client, and the docs read one shape. The first valibot issue
 *  carries the wire message the caller answers. Fill missing keys so each
 *  field supplies its own message. Keep extra keys for strict schemas to refuse. */
export const parseApiBody = <Schema extends v.GenericSchema>(
  schema: Schema,
  body: Record<string, unknown>,
  formatIssue: (issue: v.BaseIssue<unknown>) => string = (issue) =>
    issue.message,
): Result<v.InferOutput<Schema>> => {
  const entries = objectEntries(schema);
  const declared =
    entries === null ? body : mapValues(entries, (_, key) => body[key]);
  const parsed = v.safeParse(
    schema,
    schema.type === "strict_object" ? { ...body, ...declared } : declared,
  );
  return parsed.success
    ? okResult(parsed.output)
    : errorResult(formatIssue(parsed.issues[0]));
};

/** The optional slug field accepted on an update when creates auto-generate one. */
export const UPDATE_SLUG_FIELD = {
  slug: normalizedSlugSchema("slug must be a string"),
} as const;

/** One admin API row: the fields the client reads plus the server-owned id.
 *  The row stays open, because the server owns the rest of the stored row. */
export const idRow = <const Entries extends Record<string, v.GenericSchema>>(
  entries: Entries,
): ObjectBodySchema<Entries, "idRow"> =>
  v.looseObject({ ...entries, id: v.number() }) as ObjectBodySchema<
    Entries,
    "idRow"
  >;
