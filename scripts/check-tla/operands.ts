import ts from "typescript";
import { follow } from "#scripts/fp.ts";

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

type Carries = (node: ts.Node) => boolean;
type Loses = (value: ts.Node, target: ts.Node) => boolean;

const variable = (
  node: ts.VariableDeclaration,
  value: ts.Expression,
  holds: Carries,
  loses: Loses,
) =>
  (!constant(node) && holds(value)) || (!!node.type && loses(value, node.type));

const declaration = (node: ts.Node, holds: Carries, loses: Loses) => {
  if (ts.isVariableDeclaration(node) && node.initializer)
    return variable(node, node.initializer, holds, loses);
  if (
    ts.isParameter(node) ||
    ts.isBindingElement(node) ||
    ts.isPropertyDeclaration(node)
  )
    return !!node.initializer && holds(node.initializer);
  if (ts.isReturnStatement(node) && node.expression) {
    const fn = ts.findAncestor(node, ts.isFunctionLike);
    return !!fn?.type && loses(node.expression, fn.type);
  }
  if (ts.isArrowFunction(node))
    return !!node.type && !ts.isBlock(node.body) && loses(node.body, node.type);
  if (
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    return loses(node.expression, node);
  return;
};

const access = (node: ts.Node, holds: Carries, symbolic: Carries) => {
  if (ts.isPropertyAccessExpression(node)) return symbolic(node.expression);
  if (ts.isElementAccessExpression(node))
    return symbolic(node.expression) || holds(node.argumentExpression);
  if (ts.isConditionalExpression(node)) return holds(node.condition);
  if (ts.isForOfStatement(node)) return symbolic(node.expression);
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
  ts.SyntaxKind.ArrayLiteralExpression,
  ts.SyntaxKind.ObjectLiteralExpression,
  ts.SyntaxKind.FunctionExpression,
]);

// Only the emitter can inspect metadata or copy a term into another term.
const metadata = new Set([
  ts.SyntaxKind.TypeOfExpression,
  ts.SyntaxKind.SpreadAssignment,
  ts.SyntaxKind.PropertyAccessExpression,
  ts.SyntaxKind.ElementAccessExpression,
  ts.SyntaxKind.AsExpression,
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.ReturnStatement,
]);
/* jscpd:ignore-end */

/** Calls have a separate policy. Other expressions consume their operands natively. */
export const unsafeUse = (
  node: ts.Node,
  holds: Carries,
  symbolic: Carries,
  loses: Loses,
  internal: boolean,
): boolean => {
  if (transparent.has(node.kind) || (internal && metadata.has(node.kind)))
    return false;
  const unsafe =
    declaration(node, holds, loses) ?? access(node, holds, symbolic);
  if (unsafe !== undefined) return unsafe;
  if (!ts.isExpression(node) && !nativeControl.has(node.kind)) return false;
  return (
    ts.forEachChild(node, (part) =>
      ts.isExpression(part) && holds(part) ? true : undefined,
    ) === true
  );
};
