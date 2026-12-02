import {
  type ParseResult,
  type Program,
  parseSync,
} from "npm:oxc-parser@0.132.0";

/** Parse one module and reject a recovered tree before any caller uses it.
 * The result carries the comments beside the program. */
export const parseModule = (file: string, source: string): ParseResult => {
  const result = parseSync(file, source, { sourceType: "module" });
  const error = result.errors[0];
  if (error !== undefined) {
    throw new Error(`${file} does not parse: ${error.message}`);
  }
  return result;
};

/** Parse one module and reject a recovered tree before any caller uses it. */
export const parseProgram = (file: string, source: string): Program =>
  parseModule(file, source).program;

/** One top-level statement of a parsed module, as the parser types it. */
export type ParsedStatement = Program["body"][number];
