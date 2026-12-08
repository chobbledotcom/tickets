import ts from "typescript";
import { lazyRef } from "#fp";
import { fieldNameText } from "#scripts/unread-fields/fields/names.ts";
import {
  exportedFields,
  type OwnedField,
} from "#scripts/unread-fields/fields.ts";
import { answered } from "#scripts/unread-fields/host.ts";
import { ownerPath, reaching } from "#scripts/unread-fields/identity.ts";

const OPTIONS: ts.CompilerOptions = {
  strict: true,
  target: ts.ScriptTarget.ESNext,
};

const versions = new Map<string, number>();
const [getService, setService] = lazyRef<
  { dir: string; registry: ts.DocumentRegistry } | undefined
>(() => undefined);

/** The compiler's view of one small repository on disk. A source can import a
 * file nobody wrote. The miss is the point: the walk then sees no shape
 * behind the name. */
const fieldsHost = (
  dir: string,
  rootNames: string[],
): ts.LanguageServiceHost => ({
  directoryExists: ts.sys.directoryExists,
  fileExists: ts.sys.fileExists,
  getCompilationSettings: () => OPTIONS,
  getCurrentDirectory: () => dir,
  getDefaultLibFileName: (options: ts.CompilerOptions) =>
    ts.getDefaultLibFilePath(options),
  getDirectories: ts.sys.getDirectories,
  getScriptFileNames: () => rootNames,
  getScriptSnapshot: (file: string) =>
    ts.ScriptSnapshot.fromString(Deno.readTextFileSync(file)),
  getScriptVersion: (file: string) => String(versions.get(file) ?? 0),
  readDirectory: ts.sys.readDirectory,
  readFile: ts.sys.readFile,
});

/** One document registry and temp tree for every fieldsOf call in this
 * isolate. The parse of the standard library is the costly part of a call. The
 * document registry keeps that parse, so a call after the first compiles only
 * its own small sources. */
const fieldsService = (): {
  dir: string;
  registry: ts.DocumentRegistry;
} => {
  const existing = getService();
  if (existing !== undefined) return existing;
  const dir = Deno.makeTempDirSync({ prefix: "unread-fields-fields-" });
  // Every call in this isolate shares the tree, so the tree goes when the
  // isolate does.
  globalThis.addEventListener("unload", () =>
    Deno.removeSync(dir, { recursive: true }),
  );
  const created = { dir, registry: ts.createDocumentRegistry() };
  setService(created);
  return created;
};

/**
 * Compile a small repository — `shapes.ts` holding `source`, plus any files
 * passed in `more` — and hand back the fields the scanner sees in
 * `shapes.ts`. Write-only: the caller asserts on the paths and names in the
 * answer.
 */
export const fieldsOf = async (
  source: string,
  more: Record<string, string> = {},
): Promise<OwnedField[]> => {
  const { dir, registry } = fieldsService();
  const files = { ...more, "shapes.ts": source };
  const rootNames = Object.keys(files).map((file) => `${dir}/${file}`);
  for (const [file, text] of Object.entries(files)) {
    const path = `${dir}/${file}`;
    await Deno.writeTextFile(path, text);
    versions.set(path, (versions.get(path) ?? 0) + 1);
  }
  const compiler = ts.createLanguageService(
    fieldsHost(dir, rootNames),
    registry,
  );
  const program = answered(
    compiler.getProgram(),
    "program for the fields walk",
  );
  const scanned = answered(
    program.getSourceFile(`${dir}/shapes.ts`),
    "the scanned file",
  );
  return exportedFields(program.getTypeChecker(), dir)(scanned).fields;
};

/** The readable reach of the first name of every field the scan found. */
export const pathsOf = (fields: readonly OwnedField[]): string[] =>
  fields.map((field) =>
    reaching(ownerPath(field.owner), fieldNameText(field.names[0])),
  );
