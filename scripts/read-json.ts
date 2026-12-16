/**
 * Reads and writes the JSON files the repository's checks keep.
 */

import * as v from "valibot";
import { removeIfPresent, withCleanup } from "#scripts/cleanup.ts";
import { nullIfNotFound } from "#scripts/not-found.ts";
import { parseJsonWith } from "#shared/read-json.ts";
import { parseJson, parseOrNull } from "#shared/validation/parse.ts";

/**
 * Reads the JSON at the file named by `path`, validated against `schema`.
 * `Missing` names what an unreadable or wrong-shaped file becomes.
 */
type SchemaRead<Missing = never> = <Schema extends v.GenericSchema>(
  path: string,
  schema: Schema,
) => Promise<v.InferOutput<Schema> | Missing>;

/** What torn text reads as, distinct from any value a parse can produce. */
const torn = Symbol("torn text");

/**
 * What the file at `path` holds, checked against `schema`. `null` means there
 * is no file, or what is there is half written or the wrong shape. A disk that
 * cannot be read at all still throws: that is not the same as "nothing here".
 *
 * A file that holds valid JSON `null` for a schema that accepts it is
 * refused loudly: this API uses `null` as its unread marker, so a null value
 * reads as missing. A torn text is checked before the schema ever sees
 * it, so a half-written file still reads as `null` even for null-accepting
 * schemas.
 */
export const readJsonOrNull: SchemaRead<null> = async (path, schema) => {
  const text = await nullIfNotFound(Deno.readTextFile(path));
  if (text === null) return null;
  const json = parseJsonWith(() => torn)(text);
  if (json === torn) return null;
  const parsed = v.safeParse(schema, json);
  if (parsed.success && parsed.output === null) {
    throw new Error(
      `The JSON at ${path} holds null, which this API uses as its "nothing" marker. ` +
        "Wrap the value (for example in an object) so it can never read as missing.",
    );
  }
  return parsed.success ? parsed.output : null;
};

/**
 * What the file at `path` holds, checked against `schema`. A file that is
 * not there, or is half written, or is the wrong shape, fails loudly: a
 * required registry that reads as empty reads as a clean run.
 *
 * The file must not hold valid JSON `null` for a schema that accepts it:
 * this API uses `null` as its unread marker, so a null value reads as
 * missing. Schemas like `v.null()` are refused here rather than conflated.
 */
export const readJsonOrThrow: SchemaRead = async (path, schema) => {
  const read = await readJsonOrNull(path, schema);
  if (read === null) {
    throw new Error(`Cannot read the JSON at ${path}.`);
  }
  return read;
};

/**
 * Write `value` at `path` as JSON a person reviews: indented, sorted by
 * insertion, and newline-terminated. A value that does not serialize —
 * `undefined`, a function, a symbol — fails here. It never writes invalid
 * JSON.
 */
export const writeJsonFile = async (
  path: string,
  value: unknown,
): Promise<void> => {
  const text = JSON.stringify(value, null, 2);
  if (text === undefined) {
    throw new Error(`Cannot write JSON to ${path}: the value has no JSON.`);
  }
  await Deno.writeTextFile(path, `${text}\n`);
};

/** Read and parse a required JSON file against `schema`, propagating missing-file
 * and schema errors directly. */
export const readParsedJson: SchemaRead = async (path, schema) =>
  parseJson(schema, await Deno.readTextFile(path));

/** Parse JSON text against `schema`, returning null on torn JSON or wrong shape. */
export const parseJsonSchemaOrNull = <Schema extends v.GenericSchema>(
  schema: Schema,
  text: string,
): v.InferOutput<Schema> | null => {
  const json = parseJsonWith(() => torn)(text);
  return json === torn ? null : parseOrNull(schema, json);
};

/** Accept an omitted or `null` external JSON field, normalizing `null` to `undefined`. */
export const nullishField = <Schema extends v.GenericSchema>(schema: Schema) =>
  v.pipe(
    v.nullish(schema),
    v.transform(
      (value): v.InferOutput<Schema> | undefined => value ?? undefined,
    ),
  );

/** Accept a `null` external JSON field and replace `null` with `fallback`. */
export const nullableOr = <Schema extends v.GenericSchema>(
  schema: Schema,
  fallback: v.InferOutput<Schema>,
) =>
  v.pipe(
    v.nullable(schema),
    v.transform((value): v.InferOutput<Schema> => value ?? fallback),
  );

/** Write `content` to `path` via a sibling temp file and atomic rename. */
export const writeTextFileAtomic = (
  path: string,
  content: string,
): Promise<void> => {
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  return withCleanup(async () => {
    await Deno.writeTextFile(temp, content);
    await Deno.rename(temp, path);
  }, [() => removeIfPresent(temp)]);
};
