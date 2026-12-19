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
  | { kind: "whole_number"; min: number }
  | { kind: "whole_number_range"; max: number; min: number };

type PipeItem = {
  readonly pipe?: readonly PipeItem[];
  readonly requirement?: unknown;
  readonly type: string;
};

/** Collect every pipe action across nested `v.pipe(...)` wrappers. */
const pipeActionsOf = (schema: PipeItem): readonly PipeItem[] => {
  const pipe = schema.pipe;
  if (!pipe) return [];
  return pipe.flatMap((item) =>
    // recursion-ignore: bounded by static schema nesting depth
    item.pipe ? pipeActionsOf(item) : [item],
  );
};

/** Numeric bounds carried by pipe actions of `type` (`min_value` or `max_value`). */
const numericBounds = (
  actions: readonly PipeItem[],
  type: "max_value" | "min_value",
): number[] =>
  actions.flatMap((item) =>
    item.type === type && typeof item.requirement === "number"
      ? [item.requirement]
      : [],
  );

/** Read integer-with-minimum (and optional maximum) constraints across nested
 *  `v.pipe(...)` wrappers. */
const numberShapeOf = (schema: v.GenericSchema): SchemaShape => {
  const actions = pipeActionsOf(schema as PipeItem);
  const isWhole = actions.some(
    (item) => item.type === "integer" || item.type === "safe_integer",
  );
  const mins = numericBounds(actions, "min_value");
  if (!isWhole || mins.length === 0) return { kind: "number" };
  const min = Math.max(...mins);
  const maxes = numericBounds(actions, "max_value");
  return maxes.length > 0
    ? { kind: "whole_number_range", max: Math.min(...maxes), min }
    : { kind: "whole_number", min };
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
    case "strict_object":
    case "object": {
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
