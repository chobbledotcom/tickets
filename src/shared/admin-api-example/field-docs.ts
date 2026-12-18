/**
 * The fields each documented write accepts. The rows come from the field list
 * or the body schema that the server reads. The docs page therefore cannot
 * leave out a field that the server accepts.
 */

import type * as v from "valibot";
import { columnName } from "#shared/column-names.ts";
import { firstOf } from "#shared/required-value.ts";
import { FIELD_KINDS } from "#shared/rest/field-kinds.ts";
import { readBody } from "#shared/rest/field-reads.ts";
import type { FieldSpec, FieldSpecs } from "#shared/rest/field-specs.ts";
import { type SchemaShape, schemaShape } from "#shared/rest/schema-shape.ts";
import { TEXT } from "./value-forms.ts";

/** The form of one field's value. The docs page has one text for each form. */
export type ValueForm =
  | { form: "contact_fields" }
  | { form: "date" }
  | { form: "day_prices" }
  | { form: "list_of"; of: ValueForm }
  | { form: "number" }
  | { form: "object"; names: readonly string[] }
  | { form: "one_of"; names: readonly string[] }
  | { form: "or_empty"; of: ValueForm }
  | { form: "or_null"; of: ValueForm }
  | { form: "price" }
  | { form: "switch" }
  | { form: "text" }
  | { form: "time" }
  | { form: "whole_number"; min: number }
  | { form: "whole_number_range"; max: number; min: number };

/** One documented field. `defaultJson` is the value a create stores when the
 *  body leaves the field out, as JSON text. It is null when the body must
 *  supply the field, when the stored value is empty, and on an update, which
 *  keeps the stored value. */
export type FieldDocRow = {
  defaultJson: string | null;
  key: string;
  required: boolean;
  value: ValueForm;
};

/** The field rows of one resource's create and its update. */
export type FieldDocs = {
  create: readonly FieldDocRow[];
  update: readonly FieldDocRow[];
};

/** JSON text of a value, or null when there is no value to show. */
const jsonOrNull = (value: unknown): string | null =>
  value === undefined || value === "" ? null : JSON.stringify(value);

/** The create row of one declared field. The JSON read of an empty body
 *  decides: a refusal means the body must supply the field. */
const createRow = (field: FieldSpec): FieldDocRow => {
  const read = readBody([field], {}, null, new Map());
  return {
    defaultJson: read.ok
      ? jsonOrNull(field.default ?? Object.values(read.value)[0])
      : null,
    key: columnName(field.key),
    required: !read.ok,
    value: FIELD_KINDS[field.kind].docs(field),
  };
};

/** A body key that a write declares for itself, such as a list of linked ids
 *  or a booking line. */
export type ExtraField =
  | {
      /** Only update takes this key. Update keys are optional. */
      only: "update";
      required?: never;
      value: ValueForm;
    }
  | {
      /** Create-only when `"create"`. Both verbs take it when absent. */
      only?: "create";
      /** Whether a create must supply the key. */
      required?: boolean;
      value: ValueForm;
    };

/** The body keys a write declares for itself, by key. */
export type ExtraFieldMap = Readonly<Record<string, ExtraField>>;

const byKey = (rows: FieldDocRow[]): FieldDocRow[] =>
  rows.toSorted((a, b) => a.key.localeCompare(b.key));

/** The row of one declared body key. */
const extraRow = (
  verb: "create" | "update",
  key: string,
  field: ExtraField,
): FieldDocRow => ({
  defaultJson: null,
  key,
  required: verb === "create" && field.required === true,
  value: field.value,
});

/** An update keeps each stored field that the body does not name. */
const UPDATE_FACTS = { defaultJson: null, required: false };

/** Whether a verb takes one declared key: no other verb owns it. */
const takesKey =
  (verb: "create" | "update") =>
  ([, field]: readonly [string, ExtraField]): boolean =>
    field.only === undefined || field.only === verb;

/** The rows of the body keys that a write declares for itself. */
export const extraFieldDocs = (extras: ExtraFieldMap): FieldDocs => {
  const rowsFor = (verb: "create" | "update"): FieldDocRow[] =>
    Object.entries(extras)
      .filter(takesKey(verb))
      .map((entry) => extraRow(verb, ...entry));
  return { create: byKey(rowsFor("create")), update: byKey(rowsFor("update")) };
};

/** Body schemas and update-required keys for body keys outside a field list. */
export type ExtraBodySchemas = {
  create?: v.GenericSchema | undefined;
  update?: v.GenericSchema | undefined;
  updateRequired?: readonly string[] | undefined;
};

/** Rows from one write body schema that sit outside the field list and are open
 *  to this viewer, marking any key in `required` as required. */
const extraSchemaRows = (
  schema: v.GenericSchema | undefined,
  exclude: ReadonlySet<string>,
  required: ReadonlySet<string>,
): FieldDocRow[] =>
  schema === undefined
    ? []
    : schemaRows(schema, exclude).map((row) =>
        required.has(row.key) ? { ...row, required: true } : row,
      );

/** The field rows of a resource that a field list declares, plus any extra keys
 *  declared on its body schemas. A key that the viewer cannot set has no row. */
export const specFieldDocs = (
  fields: FieldSpecs,
  closed: ReadonlySet<string>,
  schemas: ExtraBodySchemas = {},
): FieldDocs => {
  const listed = fields
    .filter((field) => !closed.has(columnName(field.key)))
    .map(createRow);
  const exclude = new Set([
    ...fields.map((field) => columnName(field.key)),
    ...closed,
  ]);
  return {
    create: byKey([
      ...listed,
      ...extraSchemaRows(schemas.create, exclude, new Set()),
    ]),
    update: byKey([
      ...listed.map((row) => ({ ...row, ...UPDATE_FACTS })),
      ...extraSchemaRows(
        schemas.update,
        exclude,
        new Set(schemas.updateRequired),
      ),
    ]),
  };
};

/** The value form of one schema shape. A shape with no form here stops the
 *  docs page, so a new body shape cannot go undocumented. */
const formOf = (shape: SchemaShape): ValueForm => {
  switch (shape.kind) {
    case "array":
      // recursion-ignore: bounded by static schema nesting depth
      return { form: "list_of", of: formOf(shape.item) };
    case "boolean":
      return { form: "switch" };
    case "nullable":
      // recursion-ignore: bounded by static schema nesting depth
      return { form: "or_null", of: formOf(shape.of) };
    case "number":
      return { form: "number" };
    case "object":
      return { form: "object", names: Object.keys(shape.entries) };
    case "optional":
      // recursion-ignore: bounded by static schema nesting depth
      return formOf(shape.of);
    case "picklist":
      return { form: "one_of", names: shape.options };
    case "string":
      return TEXT;
    case "whole_number":
      return { form: "whole_number", min: shape.min };
    case "whole_number_range":
      return { form: "whole_number_range", max: shape.max, min: shape.min };
    case "unknown":
      throw new Error(`No documented value form for a ${shape.type} schema`);
  }
};

const objectRows = (
  schema: v.GenericSchema,
  exclude: ReadonlySet<string>,
): FieldDocRow[] => {
  const shape = schemaShape(schema);
  if (shape.kind !== "object") {
    throw new Error(`A documented body must be an object, not ${schema.type}`);
  }
  return byKey(
    Object.entries(shape.entries)
      .filter(([key]) => !exclude.has(key))
      .map(([key, entry]) => ({
        defaultJson: null,
        key,
        required: entry.kind !== "optional",
        value: formOf(entry),
      })),
  );
};

/** A variant requires a field only when every option requires it. */
export const schemaRows = (
  schema: v.GenericSchema,
  exclude: ReadonlySet<string> = new Set(),
): FieldDocRow[] => {
  if (schema.type !== "variant") return objectRows(schema, exclude);
  const { options } = schema as v.GenericSchema & {
    readonly options: readonly v.GenericSchema[];
  };
  const rows = options.flatMap((option) => objectRows(option, exclude));
  const fields = Map.groupBy(rows, (row) => row.key);
  return byKey(
    [...fields.values()].map((group): FieldDocRow => {
      const [first] = firstOf(group, "A documented field requires a schema");
      const required =
        group.length === options.length && group.every((row) => row.required);
      const choices = group.flatMap(({ value }) =>
        value.form === "one_of" ? value.names : [],
      );
      return {
        ...first,
        required,
        value: choices.length
          ? { form: "one_of", names: [...new Set(choices)] }
          : first.value,
      };
    }),
  );
};
