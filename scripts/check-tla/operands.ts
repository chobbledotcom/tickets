import ts from "typescript";
import { follow } from "#scripts/fp.ts";
import type { ExpressionTypes } from "./types.ts";

export const calleeOf = (node: ts.CallExpression | ts.NewExpression) =>
  follow<ts.Expression>(node.expression, (part) =>
    ts.isParenthesizedExpression(part) ||
    ts.isNonNullExpression(part) ||
    ts.isAsExpression(part) ||
    ts.isSatisfiesExpression(part) ||
    ts.isTypeAssertionExpression(part)
      ? part.expression
      : undefined,
  );

export const receiverOf = (callee: ts.Expression) =>
  ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)
    ? callee.expression
    : undefined;

export const constant = (binding: ts.VariableDeclaration) =>
  (binding.parent.flags & ts.NodeFlags.Const) !== 0;

const variable = (
  node: ts.VariableDeclaration,
  value: ts.Expression,
  { holds, loses }: ExpressionTypes,
) =>
  (!constant(node) && holds(value)) || (!!node.type && loses(value, node.type));

const binding = (node: ts.Node, tests: ExpressionTypes) => {
  if (ts.isObjectBindingPattern(node)) return tests.symbolic(node);
  if (ts.isVariableDeclaration(node) && node.initializer)
    return variable(node, node.initializer, tests);
  if (ts.isBindingElement(node))
    return (
      !!node.initializer &&
      (tests.holds(node.parent) || tests.holds(node.initializer))
    );
  if (ts.isParameter(node) || ts.isPropertyDeclaration(node))
    return !!node.initializer && tests.holds(node.initializer);
  return;
};

const conversion = (
  node: ts.Node,
  { holds, loses, losesReturn }: ExpressionTypes,
) => {
  if (ts.isReturnStatement(node) && node.expression) {
    return (
      holds(node.expression) &&
      losesReturn(ts.findAncestor(node, ts.isFunctionLike)!, node.expression)
    );
  }
  if (ts.isArrowFunction(node))
    return (
      !ts.isBlock(node.body) && holds(node.body) && losesReturn(node, node.body)
    );
  if (
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    return loses(node.expression, node);
  return;
};

const access = (
  node: ts.Node,
  { holds, symbolic, typeOf, losesMember }: ExpressionTypes,
) => {
  if (ts.isPropertyAccessExpression(node)) return symbolic(node.expression);
  if (ts.isElementAccessExpression(node))
    return (
      symbolic(node.expression) ||
      holds(node.argumentExpression) ||
      (holds(node.expression) &&
        !typeOf(node.argumentExpression).isLiteral() &&
        losesMember(typeOf(node.expression), typeOf(node)))
    );
  if (ts.isSpreadElement(node) || ts.isSpreadAssignment(node))
    return symbolic(node.expression);
  if (ts.isBinaryExpression(node)) return holds(node.left) || holds(node.right);
  if (
    ts.isComputedPropertyName(node) ||
    ts.isTemplateSpan(node) ||
    ts.isCaseClause(node)
  )
    return holds(node.expression);
  return;
};

/* jscpd:ignore-start -- static data, not code */
const nativeControl = new Set([
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.SwitchStatement,
  ts.SyntaxKind.ThrowStatement,
]);

const transparent = new Set([
  ts.SyntaxKind.ParenthesizedExpression,
  ts.SyntaxKind.NonNullExpression,
  ts.SyntaxKind.FunctionExpression,
]);

// Only the emitter can inspect metadata or copy a term into another term.
const metadata = new Set([
  ts.SyntaxKind.TypeOfExpression,
  ts.SyntaxKind.ObjectLiteralExpression,
  ts.SyntaxKind.ArrayLiteralExpression,
  ts.SyntaxKind.SpreadAssignment,
  ts.SyntaxKind.PropertyAccessExpression,
  ts.SyntaxKind.ElementAccessExpression,
  ts.SyntaxKind.AsExpression,
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.ReturnStatement,
]);
/* jscpd:ignore-end */

const container = (
  node: ts.Node,
  { holds, symbolic, loses, losesItem, losesMember, typeOf }: ExpressionTypes,
) => {
  if (ts.isArrayLiteralExpression(node)) return losesItem(node);
  if (ts.isObjectLiteralExpression(node)) {
    if (!node.properties.some(ts.isSpreadAssignment)) return false;
    return node.properties.some((part) => {
      if (ts.isSpreadAssignment(part)) return loses(part.expression, node);
      return (
        (ts.isPropertyAssignment(part) ||
          ts.isShorthandPropertyAssignment(part)) &&
        loses(part, node)
      );
    });
  }
  if (ts.isConditionalExpression(node))
    return (
      holds(node.condition) ||
      loses(node.whenTrue, node) ||
      loses(node.whenFalse, node)
    );
  if (ts.isForOfStatement(node))
    return (
      symbolic(node.expression) ||
      (holds(node.expression) &&
        (!ts.isVariableDeclarationList(node.initializer) ||
          !(node.initializer.flags & ts.NodeFlags.Const) ||
          losesMember(
            typeOf(node.expression),
            typeOf(node.initializer.declarations[0]!),
          )))
    );
  return;
};

/** Calls have a separate policy. Other expressions consume their operands natively. */
export const unsafeUse = (
  node: ts.Node,
  tests: ExpressionTypes,
  internal: boolean,
): boolean => {
  if (transparent.has(node.kind) || (internal && metadata.has(node.kind)))
    return false;
  const holds = internal ? tests.symbolic : tests.holds;
  const unsafe =
    binding(node, tests) ??
    conversion(node, tests) ??
    access(node, tests) ??
    container(node, tests);
  if (unsafe !== undefined) return unsafe;
  if (!ts.isExpression(node) && !nativeControl.has(node.kind)) return false;
  return (
    ts.forEachChild(node, (part) =>
      ts.isExpression(part) && holds(part) ? true : undefined,
    ) === true
  );
};
