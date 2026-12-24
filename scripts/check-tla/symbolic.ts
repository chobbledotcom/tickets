import { resolve } from "@std/path";
import ts from "typescript";
import * as v from "valibot";
import {
  fileFindingLines,
  type PerFileFinding,
} from "#scripts/check-runner.ts";
import { claimUnique, collectItems, walkReachable } from "#scripts/fp.ts";
import { projectRoot, rel } from "#scripts/project-root.ts";
import { readJsonOrThrow } from "#scripts/read-json.ts";
import { aliasPaths } from "#scripts/unread-fields/aliases.ts";
import {
  answered,
  compilerOptions,
  descendantsOf,
  serviceHost,
} from "#scripts/unread-fields/host.ts";
import { callChecker } from "./calls.ts";
import { unsafeUse } from "./operands.ts";
import { expressionTypes, type ModelProgram } from "./types.ts";

/** A helper can get the private type through a re-export or a type import.
 * Only files downstream of the translator can name it. */
const importedName = (node: ts.Node) => {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return node.moduleSpecifier;
  if (ts.isImportTypeNode(node)) return node.argument.getFirstToken();
  if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword
  )
    return node.arguments[0];
  return;
};

const modelSources = ({ program, translator, checker }: ModelProgram) => {
  const importedFile = (node: ts.Node) => {
    const name = importedName(node);
    if (!name || !ts.isStringLiteralLike(name)) return;
    const to = checker.getSymbolAtLocation(name)?.valueDeclaration;
    return to && ts.isSourceFile(to) ? to : undefined;
  };
  const imports = collectItems<{ from: ts.SourceFile; to: ts.SourceFile }>(
    (emit) => {
      for (const file of program.getSourceFiles()) {
        if (program.isSourceFileDefaultLibrary(file)) continue;
        for (const node of descendantsOf(file)) {
          const to = importedFile(node);
          if (to) emit({ from: file, to });
        }
      }
    },
  );
  const incoming = Map.groupBy(imports, (edge) => edge.to);
  return walkReachable([translator], (file) =>
    (incoming.get(file) ?? []).map(({ from }) => from),
  );
};

const expressionTests = (model: ModelProgram) => {
  const { checker, translator } = model;
  const types = expressionTypes(model);
  const unsafeCall = callChecker(model, types);

  return (node: ts.Node): boolean => {
    const internal = node.getSourceFile() === translator;
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      if (!internal) return unsafeCall(node);
      return (
        node.arguments?.some(types.symbolic) === true &&
        checker
          .getResolvedSignature(node)
          ?.getDeclaration()
          ?.getSourceFile() !== translator
      );
    }
    return unsafeUse(node, types, internal);
  };
};

const issuesIn = (
  source: ts.SourceFile,
  evaluates: (node: ts.Node) => boolean,
) => {
  const firstOnLine = claimUnique<number>();
  return descendantsOf(source)
    .filter(evaluates)
    .map(
      (node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
    )
    .filter(firstOnLine)
    .map<PerFileFinding>((line) => ({
      fix: "Use a symbolic operation or a helper with symbolic parameter types.",
      line,
      problem: "JavaScript evaluates a model expression before translation.",
      rule: "native-expression",
    }));
};

/** Read model types without import or execution of the producers. */
export const symbolicFindings = async (files: string[]): Promise<string[]> => {
  const config = await readJsonOrThrow(
    resolve(projectRoot, "deno.json"),
    v.object({
      compilerOptions: v.record(v.string(), v.unknown()),
      imports: v.record(v.string(), v.string()),
    }),
  );
  const options = compilerOptions(
    projectRoot,
    aliasPaths(config.imports),
    config.compilerOptions,
  );
  const paths = [...new Set(files.map((file) => resolve(projectRoot, file)))];
  const host = serviceHost(projectRoot, paths, {
    ...options,
    allowJs: true,
    lib: ["lib.esnext.d.ts"],
    types: [],
  });
  const service = ts.createLanguageService(host);
  try {
    const program = answered(service.getProgram(), "model source program");
    for (const file of paths) answered(program.getSourceFile(file), file);
    const translator = program.getSourceFile(
      resolve(projectRoot, "scripts/verify-models/compiler/symbolic.ts"),
    );
    if (!translator) return [];
    const model = { checker: program.getTypeChecker(), program, translator };
    const evaluates = expressionTests(model);
    return modelSources(model).flatMap((source) =>
      fileFindingLines(rel(source.fileName), issuesIn(source, evaluates)),
    );
  } finally {
    service.dispose();
  }
};
