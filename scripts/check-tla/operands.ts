import ts from "typescript";
import { follow } from "#scripts/fp.ts";

const controlsFlow = (node: ts.Node) =>
  ts.isIfStatement(node) ||
  ts.isSwitchStatement(node) ||
  ts.isCaseClause(node) ||
  ts.isWhileStatement(node) ||
  ts.isDoStatement(node);

/** These forms evaluate just one operand. */
export const operandOf = (node: ts.Node): ts.Expression | undefined => {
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

export const erasesType = (
  node: ts.Node,
  holds: (node: ts.Node) => boolean,
) => {
  const loses = (input: ts.Node, output: ts.Node) =>
    holds(input) && !holds(output);
  if (
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    return loses(node.expression, node);
  if (ts.isVariableDeclaration(node) && node.type && node.initializer)
    return loses(node.initializer, node.type);
  if (ts.isArrowFunction(node) && node.type && !ts.isBlock(node.body))
    return loses(node.body, node.type);
  if (ts.isReturnStatement(node) && node.expression) {
    const fn = ts.findAncestor(node, ts.isFunctionLike);
    return !!fn?.type && loses(node.expression, fn.type);
  }
  return false;
};
