import { resolve } from "@std/path";
import ts from "typescript";
import { projectRoot } from "#scripts/project-root.ts";
import { descendantsOf } from "#scripts/unread-fields/host.ts";
import { calleeOf, constant, receiverOf } from "./operands.ts";
import type { ExpressionTypes, ModelProgram } from "./types.ts";

const transforms = ["map", "flatMap"];

export const callChecker = (
  { program, translator, checker }: ModelProgram,
  types: ExpressionTypes,
) => {
  const {
    carries,
    holds,
    symbolic,
    symbolicType,
    element,
    typeOf,
    loses,
    losesType,
  } = types;

  const identity = (fn: ts.SignatureDeclaration) => {
    if (
      !ts.isArrowFunction(fn) ||
      fn.typeParameters?.length !== 1 ||
      fn.parameters.length !== 1
    )
      return false;
    const parameter = fn.parameters[0]!;
    const type = fn.typeParameters[0]!.name.text;
    return (
      !parameter.dotDotDotToken &&
      !parameter.questionToken &&
      !parameter.initializer &&
      ts.isIdentifier(fn.body) &&
      ts.isIdentifier(parameter.name) &&
      fn.body.text === parameter.name.text &&
      parameter.type?.getText() === type &&
      (!fn.type || fn.type.getText() === type)
    );
  };

  // A helper must have a checked body. Only parameters of such helpers can
  // call a callback through its signature. Check the actual callback below.
  const checked = (fn: ts.SignatureDeclaration) => {
    if (ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn))
      return (
        !!fn.body &&
        !descendantsOf(fn.body).some(
          (node) => ts.isIdentifier(node) && node.text === "arguments",
        )
      );
    return (
      ts.isArrowFunction(fn) ||
      (ts.isFunctionTypeNode(fn) && ts.isParameter(fn.parent) && holds(fn.type))
    );
  };

  const typedCallback = (callback: ts.Expression, input?: ts.Type) => {
    const signatures = typeOf(callback).getCallSignatures();
    if (signatures.length !== 1) return false;
    const fn = signatures[0]!.getDeclaration();
    if (identity(fn)) return true;
    if (!checked(fn)) return false;
    const expected = checker
      .getContextualType(callback)
      ?.getCallSignatures()[0];
    return fn.parameters.every((parameter, index) => {
      const slot = expected?.parameters[index];
      const required = input
        ? index === 0 && input
        : slot && checker.getTypeOfSymbolAtLocation(slot, callback);
      return !!required && !losesType(required, typeOf(parameter));
    });
  };

  const fp = resolve(projectRoot, "src/fp.ts");
  const fpMap = (
    declaration: ts.SignatureDeclaration,
  ): declaration is ts.ArrowFunction & { parent: ts.VariableDeclaration } =>
    declaration.getSourceFile().fileName === fp &&
    ts.isVariableDeclaration(declaration.parent) &&
    transforms.includes(declaration.parent.name.getText());

  const losesOutput = (output: ts.Type, result: ts.Type, flat: boolean) =>
    flat && checker.isTupleType(output)
      ? types.losesMember(output, result)
      : losesType(flat ? element(output) : output, result);

  const mapped = (
    callback: ts.Expression,
    item: ts.Type,
    result: ts.Type,
    flat: boolean,
  ) => {
    if (carries(item) && !typedCallback(callback, item)) return false;
    const signature = typeOf(callback).getCallSignatures()[0]!;
    const returned = identity(signature.getDeclaration())
      ? item
      : signature.getReturnType();
    return !losesOutput(returned, result, flat);
  };

  const checkedMap = (
    callee: ts.Expression,
    factory: ts.ArrowFunction & { parent: ts.VariableDeclaration },
    item: ts.Type,
    result: ts.Type,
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
      mapped(
        make.arguments[0]!,
        item,
        result,
        factory.parent.name.getText() === "flatMap",
      )
    );
  };

  const arrayCall = (
    node: ts.CallExpression | ts.NewExpression,
    method: string,
    receiver: ts.Expression,
  ) => {
    const args = node.arguments!;
    const source = typeOf(receiver).getNonNullableType();
    const item = source.getNumberIndexType()!;
    if (types.losesMember(source, item)) return false;
    const result = element(typeOf(node).getNonNullableType());
    if (transforms.includes(method))
      return (
        args.length === 1 &&
        mapped(args[0]!, item, result, method === "flatMap")
      );
    if (method === "concat")
      return (
        !losesType(item, result) &&
        !args.some((arg) => losesOutput(typeOf(arg), result, true))
      );
    return (
      !node.typeArguments &&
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
    if (owner === "ObjectConstructor") {
      if (
        !["values", "entries"].includes(method) ||
        args.some(symbolic) ||
        !holds(node)
      )
        return false;
      const item = element(typeOf(node));
      const value = method === "entries" ? types.slot(item, 1)! : item;
      return !types.losesMember(typeOf(args[0]!), value);
    }
    return (
      !!receiver &&
      ["Array", "ReadonlyArray"].includes(owner) &&
      arrayCall(node, method, receiver)
    );
  };

  const callable = (arg: ts.Node) => typeOf(arg).getCallSignatures().length > 0;
  const scalarRest = (rest: ts.Type) =>
    checker.isArrayType(rest) && symbolicType(rest.getNumberIndexType()!);
  const carriesArgument = (arg: ts.Expression) => {
    if (ts.isSpreadElement(arg)) return holds(arg.expression);
    if (holds(arg)) return true;
    // A native callback carries no term, but the helper can pass it one.
    return (
      callable(arg) &&
      checker
        .getContextualType(arg)
        ?.getCallSignatures()
        .some((signature) =>
          signature.parameters.some((slot) =>
            carries(checker.getTypeOfSymbolAtLocation(slot, arg)),
          ),
        ) === true
    );
  };

  const unsafeCallback = (arg: ts.Expression) =>
    callable(arg) && !typedCallback(arg);

  const unsafeHelper = (
    fn: ts.SignatureDeclaration,
    callee: ts.Expression,
    args: readonly ts.Expression[],
    result: ts.Type,
  ) => {
    if (fpMap(fn)) {
      // A mapper can close over a term even if its input holds only concrete data.
      const produced = typeOf(args[0]!).getCallSignatures()[0]!.getReturnType();
      const items = result.getCallSignatures()[0]!.getReturnType();
      return losesOutput(
        produced,
        element(items),
        fn.parent.name.getText() === "flatMap",
      );
    }
    if (ts.isArrowFunction(fn.parent) && fpMap(fn.parent)) {
      const source = typeOf(args[0]!);
      const item = source.getNumberIndexType();
      return (
        !item ||
        types.losesMember(source, item) ||
        !checkedMap(callee, fn.parent, item, element(result))
      );
    }
    return (
      !checked(fn) ||
      args.some((arg, index) => {
        if (!carriesArgument(arg)) return false;
        const parameter = fn.parameters[index] ?? fn.parameters.at(-1);
        if (!parameter || !holds(parameter)) return true;
        if (parameter.dotDotDotToken) return !scalarRest(typeOf(parameter));
        return unsafeCallback(arg) || loses(arg, parameter);
      })
    );
  };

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
    if (identity(fn)) return loses(args[0]!, node);
    if (program.isSourceFileDefaultLibrary(fn.getSourceFile()))
      return !libraryCall(node, fn, receiver);
    if (receiver && holds(receiver)) return true;
    return unsafeHelper(fn, callee, args, typeOf(node));
  };

  const unsafeSpread = (
    fn: ts.SignatureDeclaration,
    args: readonly ts.Expression[],
  ) =>
    args.some(
      (arg, i) =>
        ts.isSpreadElement(arg) &&
        (program.isSourceFileDefaultLibrary(fn.getSourceFile()) ||
          !(fn.parameters[i] ?? fn.parameters.at(-1))?.dotDotDotToken),
    );

  return (node: ts.CallExpression | ts.NewExpression): boolean => {
    const fn = checker.getResolvedSignature(node)?.getDeclaration();
    const args = node.arguments ?? [];
    const callee = calleeOf(node);
    const receiver = receiverOf(callee);
    const translatorCall = fn?.getSourceFile() === translator;
    if (!translatorCall && receiver && symbolic(receiver)) return true;
    if (
      !translatorCall &&
      !(receiver && holds(receiver)) &&
      !args.some(carriesArgument)
    )
      return false;
    if (!inspectable(fn) || unsafeSpread(fn, args)) return true;
    if (translatorCall) return args.some(unsafeCallback);
    return unsafeTarget(fn, node, callee, receiver, args);
  };
};
