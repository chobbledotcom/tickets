/** Checker-resolved values that syntax-only utility types hide. */

import ts from "typescript";
import { groupToMap, identity } from "#fp";
import { answered, descendantsOf } from "#scripts/unread-fields/host.ts";
import { remembered } from "#shared/remembered.ts";
import {
  belongsToAnotherExport,
  fieldPath,
  writtenNames,
} from "./declarations.ts";
import {
  ASYNC_CONTAINERS,
  ELEMENT_CONTAINERS,
  isLanguageSymbol,
  MAP_CONTAINERS,
  type PathChange,
  parameterWay,
  type Step,
  throughResult,
  throughWay,
} from "./steps.ts";
import type {
  TryVisitType,
  VisitContext,
  VisitNode,
  VisitType,
  WalkState,
} from "./walk-state.ts";

const typeArgumentsOf = (
  checker: ts.TypeChecker,
  type: ts.Type,
): readonly ts.Type[] => {
  if (type.aliasTypeArguments) return type.aliasTypeArguments;
  // Every container the walk accepts — an array, a tuple, a set, a record, a
  // map, an async value — resolves to a type reference, so its arguments
  // are always there to read.
  return checker.getTypeArguments(type as ts.TypeReference);
};

const builtInNameOf = (type: ts.Type, root: string): string | undefined => {
  const reference = type as ts.TypeReference;
  const symbol = type.aliasSymbol ?? reference.target?.symbol ?? type.symbol;
  return isLanguageSymbol(root, symbol) ? symbol.name : undefined;
};

const acceptedBuiltInName = (
  type: ts.Type,
  names: ReadonlySet<string>,
  root: string,
): string | undefined => {
  const name = builtInNameOf(type, root);
  return name && names.has(name) ? name : undefined;
};

const isAcceptedBuiltIn =
  (names: ReadonlySet<string>, root: string): ((type: ts.Type) => boolean) =>
  (type) =>
    acceptedBuiltInName(type, names, root) !== undefined;

export const createTypeVisitor = (
  context: VisitContext,
  visitNode: VisitNode,
): VisitType => {
  const { checker, remember, root } = context;
  const underElement = throughWay("[]");

  const typeNodesOf = remembered(
    (target: ts.Symbol): ReadonlyMap<ts.Type, readonly ts.TypeNode[]> => {
      // The target a type walk starts from is the shape the walk was opened
      // for, so it always kept the declaration that named it.
      const declarations = answered(
        target.declarations,
        "the shape a type walk started from",
      );
      const typeNodes = declarations
        .flatMap(descendantsOf)
        .filter(ts.isTypeNode);
      return groupToMap(
        (node: ts.TypeNode) => checker.getTypeAtLocation(node),
        identity,
      )(typeNodes);
    },
  );

  const visitWrittenType: TryVisitType = (path, type, state) => {
    const nodes = typeNodesOf(state.rootTarget).get(type) ?? [];
    for (const node of nodes) visitNode(path, node, state);
    return nodes.length > 0;
  };

  type ArgumentPathAt = (index: number) => PathChange | undefined;

  const pathsByPlace =
    (paths: readonly PathChange[]): ArgumentPathAt =>
    (index) =>
      paths[index];

  const visitArguments =
    (
      accepts: (type: ts.Type) => boolean,
      pathAt: ArgumentPathAt,
    ): TryVisitType =>
    (path, type, state) => {
      if (!accepts(type)) return false;
      typeArgumentsOf(checker, type).forEach((argument, index) => {
        const changePath = pathAt(index);
        if (changePath) visitType(changePath(path), argument, state);
      });
      return true;
    };

  const visitTuple = visitArguments(
    checker.isTupleType.bind(checker),
    (index) => throughWay(String(index)),
  );

  const visitArray = visitArguments(
    checker.isArrayType.bind(checker),
    pathsByPlace([underElement]),
  );

  const visitElementContainer: TryVisitType = (path, type, state) => {
    const name = acceptedBuiltInName(type, ELEMENT_CONTAINERS, root);
    if (!name) return false;
    if (name === "Record" && visitWrittenType(path, type, state)) return true;
    const value = typeArgumentsOf(checker, type).at(-1);
    if (value) visitType(underElement(path), value, state);
    return true;
  };

  const visitMap = visitArguments(
    isAcceptedBuiltIn(MAP_CONTAINERS, root),
    pathsByPlace([throughWay("keys()"), throughWay("values()")]),
  );
  const visitAsyncType = visitArguments(
    isAcceptedBuiltIn(ASYNC_CONTAINERS, root),
    pathsByPlace([throughResult]),
  );

  const visitTypeArguments: TryVisitType = (path, type, state) =>
    visitTuple(path, type, state) ||
    visitArray(path, type, state) ||
    visitElementContainer(path, type, state) ||
    visitMap(path, type, state) ||
    visitAsyncType(path, type, state);

  const visitSignature = (
    path: readonly Step[],
    signature: ts.Signature,
    way: "()" | "new ()",
    state: WalkState,
  ): void => {
    const callPath = throughWay(way)(path);
    signature.getParameters().forEach((parameter, index) => {
      // A signature's parameters keep the declaration and the name they were
      // written with. Only a checker-synthesized signature has none.
      const declaration = answered(
        parameter.valueDeclaration,
        "the declaration of a signature parameter",
      ) as ts.ParameterDeclaration;
      const type = checker.getTypeOfSymbolAtLocation(parameter, declaration);
      visitType([...callPath, parameterWay(declaration, index)], type, state);
    });
    visitType(
      throughResult(callPath),
      checker.getReturnTypeOfSignature(signature),
      state,
    );
  };

  const visitSignatures: VisitType = (path, type, state) => {
    for (const signature of checker.getSignaturesOfType(
      type,
      ts.SignatureKind.Call,
    )) {
      visitSignature(path, signature, "()", state);
    }
    for (const signature of checker.getSignaturesOfType(
      type,
      ts.SignatureKind.Construct,
    )) {
      visitSignature(path, signature, "new ()", state);
    }
  };

  const visitProperties: VisitType = (path, type, state) => {
    for (const property of checker.getPropertiesOfType(type)) {
      const names = writtenNames(property, context.root);
      const [firstName] = names;
      if (!firstName) continue;
      const value = checker.getTypeOfSymbolAtLocation(property, firstName);
      for (const name of names) {
        const inside =
          state.recordsFields &&
          !belongsToAnotherExport(context, state.rootTarget, name)
            ? remember(path, name)
            : fieldPath(path, name);
        visitType(inside, value, state);
      }
    }
  };

  const visitType: VisitType = (path, type, state): void => {
    if (
      state.activeTypes.has(type) ||
      type.flags & ts.TypeFlags.TypeParameter
    ) {
      return;
    }
    const next = {
      ...state,
      activeTypes: new Set([...state.activeTypes, type]),
    };
    if (type.isUnion()) {
      for (const part of type.types) visitType(path, part, next);
      return;
    }
    if (visitTypeArguments(path, type, next)) return;
    visitSignatures(path, type, next);
    visitProperties(path, type, next);
  };

  return visitType;
};
