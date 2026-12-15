import {
  type ParseResult,
  type Program,
  parseSync,
} from "npm:oxc-parser@0.132.0";
import { lazyRef } from "#fp";

type CachedParse = { file: string; result: ParseResult; source: string };

const [getCachedParse, setCachedParse] = lazyRef<CachedParse | undefined>(
  () => undefined,
);

/** Parse one module and reject a recovered tree before any caller uses it.
 * The result carries the comments beside the program. Reuses the parsed
 * module when consecutive calls inspect the same file and source text. */
export const parseModule = (file: string, source: string): ParseResult => {
  const cached = getCachedParse();
  if (
    cached !== undefined &&
    cached.file === file &&
    cached.source === source
  ) {
    return cached.result;
  }
  const result = parseSync(file, source, { sourceType: "module" });
  const error = result.errors[0];
  if (error !== undefined) {
    throw new Error(`${file} does not parse: ${error.message}`);
  }
  setCachedParse({ file, result, source });
  return result;
};

/** Parse one module and reject a recovered tree before any caller uses it. */
export const parseProgram = (file: string, source: string): Program =>
  parseModule(file, source).program;

/** One top-level statement of a parsed module, as the parser types it. */
export type ParsedStatement = Program["body"][number];
