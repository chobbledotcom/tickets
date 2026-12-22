import { resolve } from "node:path";
import ts from "typescript";
import {
  fileFindingLines,
  type PerFileFinding,
} from "#scripts/check-runner.ts";
import { projectRoot, rel } from "#scripts/project-root.ts";
import { aliasPaths } from "#scripts/unread-fields/aliases.ts";
import {
  answered,
  compilerOptions,
  descendantsOf,
  serviceHost,
} from "#scripts/unread-fields/host.ts";
import { remembered } from "#shared/remembered.ts";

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

const controlsFlow = (node: ts.Node) =>
  ts.isIfStatement(node) ||
  ts.isSwitchStatement(node) ||
  ts.isCaseClause(node) ||
  ts.isWhileStatement(node) ||
  ts.isDoStatement(node);

const convertsArguments = (declaration: ts.Node) =>
  (ts.isInterfaceDeclaration(declaration.parent) &&
    converters.includes(declaration.parent.name.text)) ||
  (ts.isMethodSignature(declaration) &&
    comparisons.includes(declaration.name.getText()));

/** These forms evaluate just one operand. */
const operandOf = (node: ts.Node): ts.Expression | undefined => {
  if (
    controlsFlow(node) ||
    ts.isConditionalExpression(node) ||
    ts.isForStatement(node)
  ) {
    return "expression" in node ? node.expression : node.condition;
  }
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
    return node.operand;
  }
  if (ts.isElementAccessExpression(node)) return node.argumentExpression;
  if (ts.isComputedPropertyName(node) || ts.isTemplateSpan(node)) {
    return node.expression;
  }
  return;
};

const expressionTests = (program: ts.Program, translator: ts.SourceFile) => {
  const checker = program.getTypeChecker();
  const key = expressionKey(checker, translator);
  const symbolicType = remembered((type: ts.Type): boolean => {
    const base = checker.getBaseConstraintOfType(type) ?? type;
    if (base.isUnionOrIntersection()) return base.types.some(symbolicType);
    return (
      (base.flags & ts.TypeFlags.Object) !== 0 &&
      base.getProperties().some((field) => field.escapedName === key)
    );
  });
  const symbolic = (value: ts.Expression): boolean => {
    if (symbolicType(checker.getTypeAtLocation(value))) return true;
    return (
      (ts.isParenthesizedExpression(value) ||
        ts.isAsExpression(value) ||
        ts.isTypeAssertionExpression(value)) &&
      symbolic(value.expression)
    );
  };

  const nativePredicate = (
    predicate: ts.Expression,
    receiver: ts.Expression,
  ): boolean => {
    const callback = checker.getTypeAtLocation(predicate);
    if (callback.getSymbol()?.name === "BooleanConstructor") {
      const item = checker.getTypeAtLocation(receiver).getNumberIndexType();
      return item !== undefined && symbolicType(item);
    }
    return callback
      .getCallSignatures()
      .some((call) => symbolicType(call.getReturnType()));
  };

  const checksReceiver = (
    method: ts.PropertyAccessExpression,
    first: ts.Expression | undefined,
  ) => {
    if (symbolic(method.expression)) return true;
    return (
      first !== undefined &&
      predicateMethods.includes(method.name.text) &&
      nativePredicate(first, method.expression)
    );
  };

  /** Check the library declaration, not the spelling of a local function. */
  const nativeCall = (node: ts.CallExpression | ts.NewExpression): boolean => {
    const declaration = checker.getResolvedSignature(node)?.declaration;
    if (
      !declaration ||
      !program.isSourceFileDefaultLibrary(declaration.getSourceFile())
    ) {
      return false;
    }
    const args = node.arguments ?? [];
    if (ts.isFunctionDeclaration(declaration)) {
      return (
        declaration.name !== undefined &&
        numericFunctions.includes(declaration.name.text) &&
        args.some(symbolic)
      );
    }
    if (
      ts.isPropertyAccessExpression(node.expression) &&
      checksReceiver(node.expression, args[0])
    )
      return true;
    return convertsArguments(declaration) && args.some(symbolic);
  };

  return (node: ts.Node): boolean => {
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      return (
        op !== ts.SyntaxKind.EqualsToken &&
        op !== ts.SyntaxKind.CommaToken &&
        (symbolic(node.left) || symbolic(node.right))
      );
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      return nativeCall(node);
    }
    // The translator must distinguish a literal from an expression object.
    if (ts.isTypeOfExpression(node)) {
      return node.getSourceFile() !== translator && symbolic(node.expression);
    }
    const operand = operandOf(node);
    return operand !== undefined && symbolic(operand);
  };
};

const predicateMethods = [
  "every",
  "some",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
];
const converters = [
  "BooleanConstructor",
  "NumberConstructor",
  "StringConstructor",
  "BigIntConstructor",
  "Math",
  "JSON",
];
const numericFunctions = ["isFinite", "isNaN", "parseInt", "parseFloat"];
const comparisons = ["is", "has", "includes", "indexOf", "lastIndexOf"];

const issuesIn = (
  source: ts.SourceFile,
  evaluates: (node: ts.Node) => boolean,
) =>
  descendantsOf(source)
    .filter(evaluates)
    .map<PerFileFinding>((node) => ({
      fix: "Use a symbolic operation such as not, and, eq, add or select.",
      line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      problem: "JavaScript evaluates a model expression before translation.",
      rule: "native-expression",
    }));

/** Read model types without import or execution of the producers. */
export const symbolicFindings = async (files: string[]): Promise<string[]> => {
  const config = JSON.parse(await Deno.readTextFile("deno.json"));
  const options = compilerOptions(
    projectRoot,
    aliasPaths(config.imports),
    config.compilerOptions,
  );
  const paths = files.map((file) => resolve(file));
  const host = serviceHost(projectRoot, paths, {
    ...options,
    lib: ["lib.esnext.d.ts"],
    types: [],
  });
  const service = ts.createLanguageService(host);
  const program = answered(service.getProgram(), "model source program");
  const module = resolve("scripts/verify-models/symbolic.ts");
  const translator = answered(program.getSourceFile(module), module);
  const evaluates = expressionTests(program, translator);
  const found = paths.flatMap((file) => {
    const source = answered(program.getSourceFile(file), file);
    return fileFindingLines(rel(file), issuesIn(source, evaluates));
  });
  service.dispose();
  return found;
};
