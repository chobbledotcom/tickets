import ts from "typescript";
import { claimUnique } from "#scripts/fp.ts";
import { answered } from "#scripts/unread-fields/host.ts";
import { remembered } from "#shared/remembered.ts";

export interface ModelProgram {
  checker: ts.TypeChecker;
  program: ts.Program;
  translator: ts.SourceFile;
}

/** Imports and local type names retain the translator's private render key. */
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

type Position = (
  source: ts.Type,
  read: (target: ts.Type) => ts.Type | undefined,
) => boolean;

export const expressionTypes = ({
  program,
  translator,
  checker,
}: ModelProgram) => {
  const key = expressionKey(checker, translator);
  const typeOf = (node: ts.Node) => checker.getTypeAtLocation(node);
  const fieldType = (field: ts.Symbol) =>
    checker.getTypeOfSymbolAtLocation(field, translator);
  const symbolicType = remembered((type: ts.Type): boolean => {
    const base = checker.getBaseConstraintOfType(type) ?? type;
    if (base.isUnionOrIntersection()) return base.types.some(symbolicType);
    return (
      (base.flags & ts.TypeFlags.Object) !== 0 &&
      base.getProperties().some((field) => field.escapedName === key)
    );
  });
  const sequence = (type: ts.Type) =>
    checker.isArrayType(type) || checker.isTupleType(type);
  const element = (type: ts.Type) =>
    sequence(type) ? type.getNumberIndexType()! : type;
  const slot = (type: ts.Type, index: number) => {
    const field = type.getProperty(String(index));
    return field ? fieldType(field) : type.getNumberIndexType();
  };
  const fields = (type: ts.Type) =>
    type
      .getProperties()
      .filter(
        (field) =>
          (field.flags &
            (ts.SymbolFlags.Property | ts.SymbolFlags.GetAccessor)) !==
            0 ||
          ((field.flags & ts.SymbolFlags.Method) !== 0 &&
            field.declarations?.some(
              (declaration) =>
                !program.isSourceFileDefaultLibrary(
                  declaration.getSourceFile(),
                ),
            )),
      );
  const indexed = (type: ts.Type) => checker.getIndexInfosOfType(type);
  const member = (type: ts.Type, field: ts.Symbol) => {
    const match = type
      .getProperties()
      .find((item) => item.escapedName === field.escapedName);
    return match ? fieldType(match) : type.getStringIndexType();
  };

  const results = (source: ts.Type, visit: Position) => {
    if (source.getProperty("then")) {
      const value = checker.getAwaitedType(source);
      if (value && visit(value, (dest) => checker.getAwaitedType(dest)))
        return true;
    }
    return source
      .getCallSignatures()
      .some((call, i) =>
        visit(call.getReturnType(), (dest) =>
          dest.getCallSignatures()[i]?.getReturnType(),
        ),
      );
  };

  /** Use the same positions to find terms and to check where each one goes. */
  const positions = (source: ts.Type, visit: Position): boolean => {
    if (!(source.flags & ts.TypeFlags.Object)) return false;
    if (checker.isTupleType(source)) {
      return checker
        .getTypeArguments(source as ts.TypeReference)
        .some((item, i) => visit(item, (dest) => slot(dest, i)));
    }
    if (
      indexed(source).some(({ keyType, type }) =>
        visit(
          type,
          (dest) =>
            indexed(dest).find((info) => info.keyType === keyType)?.type,
        ),
      )
    )
      return true;
    if (checker.isArrayType(source)) return false;
    if (results(source, visit)) return true;
    return fields(source).some((field) =>
      visit(fieldType(field), (dest) => member(dest, field)),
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
      return positions(type, visit);
    };
    return visit(root);
  });

  /** A typed sibling must not hide an erased field. Ordinary data can widen. */
  const losesType = (source: ts.Type, target: ts.Type | undefined): boolean => {
    const fresh = remembered((_input: ts.Type) => claimUnique<ts.Type>());
    const compare = (input: ts.Type, output: ts.Type): boolean => {
      if (!fresh(input)(output)) return false;
      if (input.isUnionOrIntersection())
        return input.types.some((part) => visit(part, output));
      const shape = checker.getBaseConstraintOfType(input) ?? input;
      return positions(shape, (child, read) =>
        visit(child, read(output.getNonNullableType())),
      );
    };
    const visit = (input: ts.Type, output: ts.Type | undefined): boolean => {
      if (input === output || !carries(input)) return false;
      if (!output || !carries(output)) return true;
      if (symbolicType(input)) return !symbolicType(output);
      return compare(input, output);
    };
    return visit(source, target);
  };

  const holds = (node: ts.Node) => carries(typeOf(node));
  const symbolic = (node: ts.Node) => symbolicType(typeOf(node));
  const loses = (value: ts.Node, target: ts.Node) =>
    losesType(typeOf(value), typeOf(target));
  const losesMember = (source: ts.Type, target: ts.Type) =>
    positions(source, (part) => losesType(part, target));
  const losesItem = (node: ts.ArrayLiteralExpression) => {
    const array = typeOf(node);
    return node.elements.some((item, i) => {
      const value = ts.isSpreadElement(item)
        ? element(typeOf(item.expression))
        : typeOf(item);
      return losesType(value, slot(array, i));
    });
  };
  const losesReturn = (fn: ts.SignatureDeclaration, value: ts.Expression) => {
    const returned = checker.getSignatureFromDeclaration(fn)!.getReturnType();
    const async = ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async;
    return losesType(
      typeOf(value),
      async ? checker.getAwaitedType(returned) : returned,
    );
  };
  return {
    carries,
    element,
    holds,
    loses,
    losesItem,
    losesMember,
    losesReturn,
    losesType,
    slot,
    symbolic,
    symbolicType,
    typeOf,
  };
};
