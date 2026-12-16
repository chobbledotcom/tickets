// effects: pure
/** The neutral shape of one valibot schema: the parts that the admin docs and
 *  the CLI describe command both read. A schema this walker cannot name keeps
 *  its valibot type, so a caller can say what it refused. */

import type * as v from "valibot";

/** One valibot schema's shape. */
export type SchemaShape =
  | { kind: "array"; item: SchemaShape }
  | { kind: "boolean" }
  | { kind: "nullable"; of: SchemaShape }
  | { kind: "number" }
  | { entries: Record<string, SchemaShape>; kind: "object" }
  | { kind: "optional"; of: SchemaShape }
  | { kind: "picklist"; options: readonly string[] }
  | { kind: "string" }
  | { kind: "unknown"; type: string }
  | { kind: "whole_number"; min: number };

type PipeAction = { readonly requirement?: unknown; readonly type: string };

/** Read integer-with-minimum constraints attached via `v.pipe(...)`. */
const numberShapeOf = (schema: v.GenericSchema): SchemaShape => {
  const pipe = (schema as { readonly pipe?: readonly PipeAction[] }).pipe;
  if (!pipe) return { kind: "number" };
  const isWhole = pipe.some(
    (item) => item.type === "integer" || item.type === "safe_integer",
  );
  const minAction = pipe.find(
    (item) => item.type === "min_value" && typeof item.requirement === "number",
  );
  return isWhole && minAction !== undefined
    ? { kind: "whole_number", min: minAction.requirement as number }
    : { kind: "number" };
};

/** An optional never field rejects a key. No JSON value can set it. */
const acceptsField = (schema: v.GenericSchema): boolean =>
  schema.type !== "optional" ||
  (schema as v.OptionalSchema<v.GenericSchema, undefined>).wrapped.type !==
    "never";

/** Read the shape of one valibot schema. */
export const schemaShape = (schema: v.GenericSchema): SchemaShape => {
  switch (schema.type) {
    case "array":
      return {
        // recursion-ignore: bounded by static schema nesting depth
        item: schemaShape(
          (schema as v.ArraySchema<v.GenericSchema, undefined>).item,
        ),
        kind: "array",
      };
    case "boolean":
      return { kind: "boolean" };
    case "nullable":
    case "optional":
      return {
        kind: schema.type,
        // recursion-ignore: bounded by static schema nesting depth
        of: schemaShape(
          (schema as v.OptionalSchema<v.GenericSchema, undefined>).wrapped,
        ),
      };
    case "literal":
      return {
        kind: "picklist",
        options: [
          String((schema as v.LiteralSchema<v.Literal, undefined>).literal),
        ],
      };
    case "number":
      return numberShapeOf(schema);
    case "object":
    case "strict_object": {
      const entries = (schema as v.ObjectSchema<v.ObjectEntries, undefined>)
        .entries;
      return {
        entries: Object.fromEntries(
          Object.entries(entries)
            .filter(([, entry]) => acceptsField(entry))
            .map(([key, entry]) => [
              key,
              // recursion-ignore: bounded by static schema nesting depth
              schemaShape(entry),
            ]),
        ),
        kind: "object",
      };
    }
    case "picklist":
      return {
        kind: "picklist",
        options: (schema as v.PicklistSchema<readonly string[], undefined>)
          .options,
      };
    case "string":
      return { kind: "string" };
    default:
      return { kind: "unknown", type: schema.type };
  }
};
