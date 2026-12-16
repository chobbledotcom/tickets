/**
 * How the compiler reaches a file, and what it hands back.
 *
 * The compiler probes far more paths than the repository has, so the helpers
 * here answer "not there" rather than fail. That is the documented behaviour
 * of the language service host, not a swallowed error.
 */

import ts from "typescript";
import { collectItems } from "#scripts/fp.ts";
import { remembered } from "#shared/remembered.ts";

/** What the compiler answered, where its own types allow nothing but this
 * scan's construction rules nothing out. A full language service over a file
 * it has parsed always has these, so nothing that reaches here is a state to
 * handle. */
export const answered = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`The compiler had no ${what}`);
  return value;
};

/** Direct semantic child nodes of a TypeScript syntax node. */
export const childrenOf = (node: ts.Node): ts.Node[] =>
  collectItems((emit) => {
    ts.forEachChild(node, emit);
  });

/** Every node in the TypeScript subtree rooted at `root`, in pre-order. */
export const descendantsOf = (root: ts.Node): ts.Node[] =>
  collectItems((emit) => {
    const visit = (node: ts.Node): void => {
      emit(node);
      ts.forEachChild(node, visit);
    };
    visit(root);
  });

/** Path of `source` relative to the scanned repository `root`. */
export const sourceRelativePath = (
  root: string,
  source: ts.SourceFile,
): string => source.fileName.replace(`${root}/`, "");

/** The two ways a probe can find nothing: no such path, or a path whose parent
 * is a file. Every other failure means a broken checkout, or a permission the
 * scan does not hold. A file dropped for one of those shrinks the report in
 * silence, so the scan raises it. */
const isAbsence = (error: unknown): boolean =>
  error instanceof Deno.errors.NotFound ||
  error instanceof Deno.errors.NotADirectory;

/** Ask the filesystem something, and answer `whenAbsent` where the path is
 * not there. Every other failure is raised. */
const probing =
  <T>(whenAbsent: T) =>
  (look: () => T): T => {
    try {
      return look();
    } catch (error) {
      if (!isAbsence(error)) throw error;
      return whenAbsent;
    }
  };

/** A file's text, or nothing when the repository does not have that path. */
const textOrNothing = (file: string): string | undefined =>
  probing<string | undefined>(undefined)(() => Deno.readTextFileSync(file));

/** Whether a path is a file, or is a directory. A path that is not there is
 * neither, which is what lets the compiler move on to its next candidate. */
export const pathIs =
  (kind: "isFile" | "isDirectory"): ((path: string) => boolean) =>
  (path) =>
    probing(false)(() => Deno.statSync(path)[kind]);

/** Whether the compiler reached a file the repository wrote itself. A
 * declaration file under `src/` is repository code, so the compiler's
 * `isDeclarationFile` flag cannot answer this. A dependency the repository
 * keeps under its own root — a vendored `node_modules`, or the Deno module
 * cache — is still a library, not repository code. The cache holds modules
 * under `npm/`, `deps/`, and `remote/`, so those path parts mark it below
 * the root only: a checkout in a folder of one of those names is still
 * repository code. */
export const belongsToRepository = (root: string, file: string): boolean => {
  if (!file.startsWith(`${root}/`)) return false;
  const inside = file.slice(root.length);
  return (
    !inside.includes("/node_modules/") &&
    !inside.includes("/npm/") &&
    !inside.includes("/deps/") &&
    !inside.includes("/remote/")
  );
};

/** Whether the language wrote a declaration down. The repository wrote a
 * declaration file under the root itself, so the compiler's
 * `isDeclarationFile` flag cannot answer this. A vendored `node_modules` or
 * a Deno module cache under the root is still a library. */
export const declaredByTheLanguage = (
  root: string,
  at: ts.Declaration,
): boolean => !belongsToRepository(root, at.getSourceFile().fileName);

/** What the repository asks the compiler for, out of its own `deno.json`.
 * Strictness changes what a type means, so a scan that leaves it out reads a
 * different repository from the one Deno checks. */
const asDeclared = (root: string, declared: unknown): ts.CompilerOptions => {
  const { errors, options } = ts.convertCompilerOptionsFromJson(declared, root);
  if (errors.length > 0) {
    const said = errors
      .map((error) => ts.flattenDiagnosticMessageText(error.messageText, " "))
      .join("; ");
    throw new Error(`The compiler refused the options in deno.json: ${said}`);
  }
  return options;
};

/** The repository's own options, with the ones the scan needs on top. Only
 * these last few are the scan's to choose: they say where the files are and
 * how to reach one from another, which is the part `deno.json` leaves to the
 * runtime. */
export const compilerOptions = (
  root: string,
  paths: Record<string, string[]>,
  declared: unknown,
): ts.CompilerOptions => ({
  ...asDeclared(root, declared),
  baseUrl: root,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  paths,
  target: ts.ScriptTarget.ESNext,
});

/** The language service's view of the repository. It reads each file once and
 * remembers the answer, misses included, because the compiler asks again. */
export const serviceHost = (
  root: string,
  files: string[],
  options: ts.CompilerOptions,
): ts.LanguageServiceHost => {
  const read = remembered(textOrNothing);
  return {
    directoryExists: pathIs("isDirectory"),
    fileExists: pathIs("isFile"),
    getCompilationSettings: () => options,
    getCurrentDirectory: () => root,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    getDirectories: ts.sys.getDirectories,
    getScriptFileNames: () => files,
    getScriptSnapshot: (file) => {
      const text = read(file);
      return text === undefined
        ? undefined
        : ts.ScriptSnapshot.fromString(text);
    },
    getScriptVersion: () => "1",
    readDirectory: ts.sys.readDirectory,
    readFile: read,
  };
};
