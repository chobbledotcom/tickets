// effects: pure
import type {
  Expression,
  Node,
  ParamPattern,
  Program,
  ReturnStatement,
} from "npm:oxc-parser@0.132.0";
import { spelling } from "#scripts/check-aliases/bindings.ts";
import { isNestedFunction } from "#scripts/node-rule.ts";
import { nodesOf, type ProgramNode } from "#scripts/walk-nodes.ts";
import type { Finding } from "./finding.ts";

/** These wrappers expose the schema in their result. Parsers do not. */
/* jscpd:ignore-start -- static data, not code */
const wrappers: Record<string, true> = {
  array: true,
  exactOptional: true,
  nonNullable: true,
  nonNullish: true,
  nonOptional: true,
  nullable: true,
  nullish: true,
  optional: true,
  readonly: true,
  undefinedable: true,
};
/* jscpd:ignore-end */

const methodName = (callee: Expression, names: ReadonlyMap<string, string>) => {
  if (callee.type === "Identifier") return names.get(callee.name);
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    names.get(callee.object.name) === "*"
  )
    return callee.property.name;
  return;
};

const isReturn = (node: ProgramNode): node is ProgramNode & ReturnStatement =>
  node.type === "ReturnStatement";

const visibleNames = (
  names: ReadonlyMap<string, string>,
  parameters: readonly ParamPattern[],
) => {
  const shadowed = parameters.flatMap((p) =>
    p.type === "Identifier" && names.has(p.name) ? [p.name] : [],
  );
  return shadowed.length === 0
    ? names
    : new Map(names.entries().filter(([name]) => !shadowed.includes(name)));
};

const exposesPipeline = (
  value: Node,
  names: ReadonlyMap<string, string>,
): boolean => {
  switch (value.type) {
    case "TSSatisfiesExpression":
    case "ParenthesizedExpression":
      return exposesPipeline(value.expression, names);
    case "ConditionalExpression":
      return (
        exposesPipeline(value.consequent, names) ||
        exposesPipeline(value.alternate, names)
      );
    case "ObjectExpression":
      return value.properties.some(
        (property) =>
          property.type === "Property" &&
          exposesPipeline(property.value, names),
      );
    case "ArrowFunctionExpression":
    case "FunctionExpression":
    case "FunctionDeclaration": {
      if (value.returnType || !value.body) return false;
      const visible = visibleNames(names, value.params);
      if (value.body.type !== "BlockStatement")
        return exposesPipeline(value.body, visible);
      return nodesOf(value.body, isNestedFunction)
        .filter(isReturn)
        .some(
          ({ argument }) =>
            argument !== null && exposesPipeline(argument, visible),
        );
    }
    case "CallExpression": {
      const {
        callee,
        arguments: [input],
      } = value;
      const method = methodName(callee, names);
      if (method === "pipe" || method === "pipeAsync") return true;
      return (
        method !== undefined &&
        Object.hasOwn(wrappers, method) &&
        input !== undefined &&
        exposesPipeline(input, names)
      );
    }
    default:
      return false;
  }
};

/** A later export clause can expose a declaration that has no export keyword. */
export const pipelineFindings = (
  program: Program,
  names: ReadonlyMap<string, string>,
): Finding[] => {
  const exposed = new Set(
    program.body.flatMap((item) => {
      if (
        item.type === "ExportDefaultDeclaration" &&
        item.declaration.type === "Identifier"
      )
        return [item.declaration.name];
      if (
        item.type !== "ExportNamedDeclaration" ||
        item.source ||
        item.exportKind === "type"
      )
        return [];
      return item.specifiers
        .filter((s) => s.exportKind !== "type")
        .map((s) => spelling(s.local));
    }),
  );
  return program.body.flatMap((item) => {
    const direct = item.type === "ExportNamedDeclaration";
    const check = (key: string, start: number, value: Node): Finding[] => {
      if (
        !(
          direct ||
          item.type === "ExportDefaultDeclaration" ||
          exposed.has(key)
        ) ||
        !exposesPipeline(value, names)
      )
        return [];
      return [
        {
          key,
          message: `Give ${key} an explicit schema type or factory return type. The inferred type exposes the full Valibot pipeline.`,
          rule: "valibot-pipeline",
          severity: "error",
          start,
        },
      ];
    };
    if (item.type === "ExportDefaultDeclaration")
      return check("default", item.declaration.start, item.declaration);
    const declaration = direct ? item.declaration : item;
    if (declaration?.type === "FunctionDeclaration" && declaration.id) {
      return check(declaration.id.name, declaration.id.start, declaration);
    }
    if (declaration?.type !== "VariableDeclaration") return [];
    return declaration.declarations.flatMap(({ id, init }) =>
      id.type === "Identifier" && !id.typeAnnotation && init
        ? check(id.name, id.start, init)
        : [],
    );
  });
};
