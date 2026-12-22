import { resolve } from "node:path";
import ts from "typescript";
import {
  fileFindingLines,
  type PerFileFinding,
} from "#scripts/check-runner.ts";
import { claimUnique, collectItems, walkReachable } from "#scripts/fp.ts";
import { projectRoot, rel } from "#scripts/project-root.ts";
import { aliasPaths } from "#scripts/unread-fields/aliases.ts";
import {
  answered,
  compilerOptions,
  descendantsOf,
  serviceHost,
} from "#scripts/unread-fields/host.ts";
import { remembered } from "#shared/remembered.ts";
import config from "../../deno.json" with { type: "json" };
import { calleeOf, erasesType, operandOf, receiverOf } from "./operands.ts";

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
  const symbolic = (value: ts.Expression) =>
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
          (field.flags & ts.SymbolFlags.Property) !== 0 &&
          visit(checker.getTypeOfSymbolAtLocation(field, translator)),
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

  /** Inspect the declaration before inference. A caller can substitute a
   * condition for T, but a generic body still sees only T. */
  const typedInput = (declaration: ts.SignatureDeclaration, index: number) => {
    // A signature alone cannot prove that a predicate is not Boolean in disguise.
    if (
      ts.isFunctionTypeNode(declaration) &&
      declaration.type.kind !== ts.SyntaxKind.VoidKeyword &&
      !holds(declaration.type)
    )
      return false;
    const parameter =
      declaration.parameters[index] ?? declaration.parameters.at(-1);
    if (
      parameter &&
      ts.isArrowFunction(declaration) &&
      declaration.parameters.length === 1 &&
      declaration.typeParameters &&
      ts.isIdentifier(declaration.body) &&
      ts.isIdentifier(parameter.name) &&
      declaration.body.text === parameter.name.text &&
      parameter.type &&
      parameter.type.getText() === declaration.typeParameters[0]?.name.text
    ) {
      return true;
    }
    return (
      parameter !== undefined &&
      (index < declaration.parameters.length || !!parameter.dotDotDotToken) &&
      holds(parameter)
    );
  };

  const typedMapper = (callback: ts.Expression) =>
    checker
      .getTypeAtLocation(callback)
      .getCallSignatures()
      .some((signature) => {
        const declaration = signature.getDeclaration();
        return (
          declaration !== undefined &&
          (declaration.parameters.length === 0 || typedInput(declaration, 0))
        );
      });

  const fp = resolve(projectRoot, "src/fp.ts");
  const fpMap = (declaration: ts.SignatureDeclaration) =>
    declaration.getSourceFile().fileName === fp &&
    ts.isVariableDeclaration(declaration.parent) &&
    transforms.includes(declaration.parent.name.getText());

  const arrayCall = (
    method: string,
    args: readonly ts.Expression[],
    symbolicItems: boolean,
  ) => {
    if (transforms.includes(method)) {
      return args.length === 1 && (!symbolicItems || typedMapper(args[0]!));
    }
    return (
      method === "concat" ||
      (["slice", "at", "flat", "toReversed"].includes(method) &&
        !args.some(holds))
    );
  };

  // The translator inspects the private key, columns and relation owners.
  const inspectsMetadata = (
    method: string,
    callback: ts.Expression | undefined,
  ) =>
    ["hasOwn", "keys", "fromEntries"].includes(method) ||
    (method === "every" &&
      !!callback &&
      typedMapper(callback) &&
      !holds(callback));

  /** Only these structural library calls preserve the values. A map must
   * also preserve the type of each input at the callback boundary. */
  const libraryCall = (
    declaration: ts.SignatureDeclaration,
    args: readonly ts.Expression[],
    symbolicItems: boolean,
    internal: boolean,
  ) => {
    if (
      !ts.isMethodSignature(declaration) ||
      !ts.isInterfaceDeclaration(declaration.parent)
    )
      return false;
    const method = declaration.name.getText();
    const owner = declaration.parent.name.text;
    if (internal && inspectsMetadata(method, args[0])) return true;
    if (owner === "ObjectConstructor")
      return ["values", "entries"].includes(method) && !args.some(symbolic);
    return (
      ["Array", "ReadonlyArray"].includes(owner) &&
      arrayCall(method, args, symbolicItems)
    );
  };

  const checkedMap = (callee: ts.Expression, factory: ts.ArrowFunction) => {
    const binding = checker.getSymbolAtLocation(callee)?.valueDeclaration;
    const make =
      binding && ts.isVariableDeclaration(binding)
        ? binding.initializer
        : callee;
    return (
      !!make &&
      ts.isCallExpression(make) &&
      checker.getResolvedSignature(make)?.getDeclaration() === factory &&
      typedMapper(make.arguments[0]!)
    );
  };

  const unsafeHelper = (
    declaration: ts.SignatureDeclaration,
    args: readonly ts.Expression[],
    callee: ts.Expression,
    symbolicItems: boolean,
    internal: boolean,
  ) => {
    if (program.isSourceFileDefaultLibrary(declaration.getSourceFile()))
      return !libraryCall(declaration, args, symbolicItems, internal);
    if (internal) return args.some(symbolic);
    if (symbolicItems) return true;
    if (fpMap(declaration)) return false;
    if (ts.isArrowFunction(declaration.parent) && fpMap(declaration.parent))
      return !checkedMap(callee, declaration.parent);
    return args.some(
      (arg, index) => holds(arg) && !typedInput(declaration, index),
    );
  };

  const hasSymbolicItems = (receiver: ts.Expression | undefined) => {
    const item =
      receiver && checker.getTypeAtLocation(receiver).getNumberIndexType();
    return item !== undefined && carries(item);
  };
  const unsafeCall = (node: ts.CallExpression | ts.NewExpression): boolean => {
    const declaration = checker.getResolvedSignature(node)?.getDeclaration();
    if (declaration?.getSourceFile() === translator) return false;
    const args = node.arguments ?? [];
    const callee = calleeOf(node);
    const receiver = receiverOf(callee);
    if (receiver && symbolic(receiver)) return true;
    const symbolicItems = hasSymbolicItems(receiver);
    if (!symbolicItems && !args.some(holds)) return false;
    if (
      !declaration ||
      (declaration.type && ts.isTypePredicateNode(declaration.type))
    )
      return true;
    return unsafeHelper(
      declaration,
      args,
      callee,
      symbolicItems,
      node.getSourceFile() === translator,
    );
  };

  const unsafeOperator = (node: ts.BinaryExpression) => {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.EqualsToken)
      return holds(node.right) && !holds(node.left);
    return (
      op !== ts.SyntaxKind.CommaToken &&
      (symbolic(node.left) || symbolic(node.right))
    );
  };
  const unsafeType = (node: ts.Node) =>
    ts.isTypeOfExpression(node)
      ? symbolic(node.expression)
      : erasesType(node, holds);
  return (node: ts.Node): boolean => {
    if (ts.isBinaryExpression(node)) return unsafeOperator(node);
    if (ts.isCallExpression(node) || ts.isNewExpression(node))
      return unsafeCall(node);
    if (node.getSourceFile() !== translator && unsafeType(node)) return true;
    const operand = operandOf(node);
    return operand !== undefined && symbolic(operand);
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
