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
import { remembered } from "#shared/remembered.ts";
import { calleeOf, constant, receiverOf, unsafeUse } from "./operands.ts";

/** Only the translator can declare this unique symbol. Its identity survives
 * imports, generic calls, mapped fields and a local name for a condition. */
const expressionKey = (checker: ts.TypeChecker, source: ts.SourceFile) => {
  const declaration = answered(
    source.statements.find(
      (node) =>
        ts.isTypeAliasDeclaration(node) && node.name.text === "Expression",
    ),
    "Expression type in symbolic.ts",
  );
  const fields = checker.getTypeAtLocation(declaration).getProperties();
  const key = fields.find(
    ({ valueDeclaration: field }) =>
      field &&
      ts.isPropertySignature(field) &&
      ts.isComputedPropertyName(field.name),
  );
  return answered(key, "private expression key in symbolic.ts").escapedName;
};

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

interface ModelProgram {
  checker: ts.TypeChecker;
  program: ts.Program;
  translator: ts.SourceFile;
}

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

const transforms = ["map", "flatMap"];

const expressionTests = ({ program, translator, checker }: ModelProgram) => {
  const key = expressionKey(checker, translator);
  const symbolicType = remembered((type: ts.Type): boolean => {
    const base = checker.getBaseConstraintOfType(type) ?? type;
    if (base.isUnionOrIntersection()) return base.types.some(symbolicType);
    return (
      (base.flags & ts.TypeFlags.Object) !== 0 &&
      base.getProperties().some((field) => field.escapedName === key)
    );
  });
  const symbolic = (value: ts.Node) =>
    symbolicType(checker.getTypeAtLocation(value));

  /** A native call can consume a condition through a record, an array or a
   * callback result. Avoid cycles in recursive record types. */
  const objectHolds = (type: ts.Type, visit: (type: ts.Type) => boolean) => {
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    const item = type.getNumberIndexType();
    if (item && visit(item)) return true;
    if (checker.isArrayType(type) || checker.isTupleType(type)) return false;
    const value = type.getStringIndexType();
    if (value && visit(value)) return true;
    if (type.getCallSignatures().some((call) => visit(call.getReturnType())))
      return true;
    return type
      .getProperties()
      .some(
        (field) =>
          (field.flags &
            (ts.SymbolFlags.Property | ts.SymbolFlags.GetAccessor)) !==
            0 && visit(checker.getTypeOfSymbolAtLocation(field, translator)),
      );
  };
  const carries = remembered((root: ts.Type) => {
    const unseen = claimUnique<ts.Type>();
    const visit = (type: ts.Type): boolean => {
      if (!unseen(type)) return false;
      if (symbolicType(type)) return true;
      const constraint = checker.getBaseConstraintOfType(type);
      if (constraint && constraint !== type) return visit(constraint);
      if (type.isUnionOrIntersection()) return type.types.some(visit);
      return objectHolds(type, visit);
    };
    return visit(root);
  });
  const holds = (node: ts.Node) => carries(checker.getTypeAtLocation(node));

  // A second symbolic field cannot vouch for a sibling that lost its type.
  const loses = (value: ts.Node, target: ts.Node) => {
    const input = checker.getTypeAtLocation(value);
    if (!carries(input)) return false;
    const output = checker.getTypeAtLocation(target);
    if (symbolicType(input)) return !symbolicType(output);
    const source = input.getNumberIndexType() ?? input;
    const dest = output.getNumberIndexType() ?? output;
    return !carries(dest) || !checker.isTypeAssignableTo(dest, source);
  };
  const identity = (fn: ts.SignatureDeclaration) => {
    if (
      !ts.isArrowFunction(fn) ||
      !fn.typeParameters ||
      fn.parameters.length !== 1
    )
      return false;
    const parameter = fn.parameters[0]!;
    const type = fn.typeParameters[0]!.name.text;
    return (
      ts.isIdentifier(fn.body) &&
      ts.isIdentifier(parameter.name) &&
      fn.body.text === parameter.name.text &&
      parameter.type?.getText() === type &&
      (!fn.type || fn.type.getText() === type)
    );
  };

  // A helper must have a checked body. Only parameters of such helpers can
  // call a callback through its signature. Check the actual callback below.
  const checked = (fn: ts.SignatureDeclaration) =>
    ts.isArrowFunction(fn) ||
    ts.isFunctionExpression(fn) ||
    (ts.isFunctionDeclaration(fn) && !!fn.body) ||
    (ts.isFunctionTypeNode(fn) && ts.isParameter(fn.parent) && holds(fn.type));

  const typedCallback = (callback: ts.Expression, input?: ts.Type) => {
    const signatures = checker.getTypeAtLocation(callback).getCallSignatures();
    if (signatures.length !== 1) return false;
    const fn = signatures[0]!.getDeclaration();
    if (identity(fn)) return true;
    if (!checked(fn)) return false;
    const expected = checker
      .getContextualType(callback)
      ?.getCallSignatures()[0];
    return fn.parameters.every((parameter, index) => {
      if (!holds(parameter)) return false;
      if (input)
        return (
          index === 0 &&
          checker.isTypeAssignableTo(
            checker.getTypeAtLocation(parameter),
            input,
          )
        );
      const slot = expected?.parameters[index];
      if (!slot) return false;
      const actual = checker.getTypeAtLocation(parameter);
      const required = checker.getTypeOfSymbolAtLocation(slot, callback);
      return checker.isTypeAssignableTo(actual, required);
    });
  };

  const fp = resolve(projectRoot, "src/fp.ts");
  const fpMap = (declaration: ts.SignatureDeclaration) =>
    declaration.getSourceFile().fileName === fp &&
    ts.isVariableDeclaration(declaration.parent) &&
    transforms.includes(declaration.parent.name.getText());

  const checkedMap = (
    callee: ts.Expression,
    factory: ts.ArrowFunction,
    item: ts.Type,
  ) => {
    const binding = checker.getSymbolAtLocation(callee)?.valueDeclaration;
    const make =
      binding && ts.isVariableDeclaration(binding)
        ? constant(binding) && binding.initializer
        : callee;
    return (
      !!make &&
      ts.isCallExpression(make) &&
      checker.getResolvedSignature(make)?.getDeclaration() === factory &&
      typedCallback(make.arguments[0]!, item)
    );
  };

  const arrayCall = (
    node: ts.CallExpression | ts.NewExpression,
    method: string,
    receiver: ts.Expression,
  ) => {
    const args = node.arguments!;
    const item = checker.getTypeAtLocation(receiver).getNumberIndexType();
    if (transforms.includes(method))
      return (
        args.length === 1 &&
        (!item || !carries(item) || typedCallback(args[0]!, item))
      );
    if (method === "concat") return holds(node);
    return (
      ["slice", "at", "flat", "toReversed"].includes(method) &&
      !args.some(holds)
    );
  };

  const libraryCall = (
    node: ts.CallExpression | ts.NewExpression,
    declaration: ts.SignatureDeclaration,
    receiver: ts.Expression | undefined,
  ) => {
    if (
      !ts.isMethodSignature(declaration) ||
      !ts.isInterfaceDeclaration(declaration.parent)
    )
      return false;
    const method = declaration.name.getText();
    const owner = declaration.parent.name.text;
    const args = node.arguments!;
    if (owner === "ObjectConstructor")
      return (
        ["values", "entries"].includes(method) &&
        !args.some(symbolic) &&
        holds(node)
      );
    return (
      !!receiver &&
      ["Array", "ReadonlyArray"].includes(owner) &&
      arrayCall(node, method, receiver)
    );
  };

  const callable = (arg: ts.Node) =>
    checker.getTypeAtLocation(arg).getCallSignatures().length > 0;
  const scalarRest = (rest: ts.Type) =>
    checker.isArrayType(rest) && symbolicType(rest.getNumberIndexType()!);
  const unsafeArgument = (
    arg: ts.Expression,
    parameter?: ts.ParameterDeclaration,
  ) => {
    if (!parameter || !holds(parameter)) return true;
    if (parameter.dotDotDotToken)
      return !scalarRest(checker.getTypeAtLocation(parameter));
    if (callable(arg)) return !typedCallback(arg);
    return loses(arg, parameter);
  };

  const unsafeHelper = (
    fn: ts.SignatureDeclaration,
    callee: ts.Expression,
    args: readonly ts.Expression[],
  ) => {
    if (fpMap(fn)) return false;
    if (ts.isArrowFunction(fn.parent) && fpMap(fn.parent)) {
      const item = checker.getTypeAtLocation(args[0]!).getNumberIndexType();
      return !item || !checkedMap(callee, fn.parent, item);
    }
    return (
      !checked(fn) ||
      args.some(
        (arg, index) =>
          holds(arg) &&
          unsafeArgument(arg, fn.parameters[index] ?? fn.parameters.at(-1)),
      )
    );
  };

  const unsafeCallback = (arg: ts.Expression) =>
    callable(arg) && !typedCallback(arg);

  const inspectable = (
    fn: ts.SignatureDeclaration | undefined,
  ): fn is ts.SignatureDeclaration =>
    !!fn && !(fn.type && ts.isTypePredicateNode(fn.type));

  const unsafeTarget = (
    fn: ts.SignatureDeclaration,
    node: ts.CallExpression | ts.NewExpression,
    callee: ts.Expression,
    receiver: ts.Expression | undefined,
    args: readonly ts.Expression[],
  ) => {
    if (identity(fn)) return !holds(node);
    if (program.isSourceFileDefaultLibrary(fn.getSourceFile()))
      return !libraryCall(node, fn, receiver);
    if (receiver && holds(receiver)) return true;
    return unsafeHelper(fn, callee, args);
  };
  const unsafeCall = (node: ts.CallExpression | ts.NewExpression): boolean => {
    const fn = checker.getResolvedSignature(node)?.getDeclaration();
    const args = node.arguments ?? [];
    const callee = calleeOf(node);
    const receiver = receiverOf(callee);
    if (fn?.getSourceFile() === translator) return args.some(unsafeCallback);
    if (receiver && symbolic(receiver)) return true;
    if (!(receiver && holds(receiver)) && !args.some(holds)) return false;
    return !inspectable(fn) || unsafeTarget(fn, node, callee, receiver, args);
  };

  return (node: ts.Node): boolean => {
    const internal = node.getSourceFile() === translator;
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      if (!internal) return unsafeCall(node);
      return (
        node.arguments?.some(symbolic) === true &&
        checker
          .getResolvedSignature(node)
          ?.getDeclaration()
          ?.getSourceFile() !== translator
      );
    }
    return unsafeUse(
      node,
      internal ? symbolic : holds,
      symbolic,
      loses,
      internal,
    );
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
  const paths = files.map((file) => resolve(projectRoot, file));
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
      resolve(projectRoot, "scripts/verify-models/symbolic.ts"),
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
