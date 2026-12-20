// effects: pure
import * as v from "valibot";

/** Verb, method and whether the path names one row, in registration order. */
export const STANDARD_ROUTES = [
  ["list", "GET", false],
  ["get", "GET", true],
  ["create", "POST", false],
  ["update", "PUT", true],
  ["delete", "DELETE", true],
] as const;

/** One entry's shared table fields: its label, its path, and the two envelopes
 *  the server answers with. The list envelope is keyed by the path and the
 *  single envelope by the lowercased label, which is also how the id param is
 *  named. */
export const resourceTableRow = <
  const Label extends string,
  const Path extends string,
  Row extends v.GenericSchema,
>(
  label: Label,
  path: Path,
  row: Row,
): {
  label: Label;
  listSchema: v.GenericSchema<
    { [K in Path]: v.InferInput<Row>[] } & { [key: string]: unknown },
    { [K in Path]: v.InferOutput<Row>[] } & { [key: string]: unknown }
  >;
  path: Path;
  singleSchema: v.GenericSchema<
    { [K in Lowercase<Label>]: v.InferInput<Row> } & { [key: string]: unknown },
    { [K in Lowercase<Label>]: v.InferOutput<Row> } & {
      [key: string]: unknown;
    }
  >;
} => ({
  label,
  listSchema: v.looseObject({ [path]: v.array(row) } as {
    [K in Path]: v.ArraySchema<Row, undefined>;
  }),
  path,
  singleSchema: v.looseObject({ [label.toLowerCase()]: row } as {
    [K in Lowercase<Label>]: Row;
  }),
});

/** Read and update custom routes for one settings subpath. */
export const readWriteCustomRoutes = <
  const Subpath extends string,
  ResponseSchema extends v.GenericSchema,
  BodySchema extends v.GenericSchema,
>(
  subpath: Subpath,
  responseSchema: ResponseSchema,
  bodySchema: BodySchema,
) => ({
  get: {
    method: "GET" as const,
    responseSchema,
    subpath,
  },
  put: {
    bodySchema,
    method: "PUT" as const,
    responseSchema,
    subpath,
  },
});
