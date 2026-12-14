import type { ParseResult } from "npm:oxc-parser@0.132.0";
import { mapNotNullish, uniqueBy } from "#fp";
import { type Alias, resolveSpecifier } from "#scripts/check-imports/rules.ts";
import { nodesOf, type ProgramNode } from "#scripts/walk-nodes.ts";
import type { Finding } from "./finding.ts";

const sdk = /^(?:npm:)?(?:@types\/)?(stripe|sass|three)(?=@|\/|$)/;
const directive =
  /^\s*@(ts-types|deno-types|ts-self-types)\s*=\s*["']?([^\s"']+)/i;

const localTypes = (start: number, key: string): Finding => ({
  key,
  message:
    "Use the package types or its upstream @types package. Do not copy SDK declarations.",
  rule: "sdk-types",
  severity: "error",
  start,
});

const literal = (node: unknown): string | undefined => {
  if (!node || typeof node !== "object") return;
  if ("value" in node && typeof node.value === "string") return node.value;
  if (
    "quasis" in node &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1
  ) {
    return node.quasis[0].value.cooked;
  }
  return;
};

const moduleName = (node: ProgramNode): string | undefined => {
  switch (node.type) {
    case "TSModuleDeclaration":
      return literal(node.id);
    case "TSExternalModuleReference":
      return literal(node.expression);
    case "TSImportType":
      return literal(node.source ?? node.argument);
    case "ImportDeclaration":
    case "ImportExpression":
    case "ExportAllDeclaration":
    case "ExportNamedDeclaration":
      return literal(node.source);
    default:
      return;
  }
};

const dependency = (
  aliases: Alias[],
  node: ProgramNode,
): Finding | undefined => {
  const name = moduleName(node);
  if (!name || typeof node.start !== "number") return;
  if (node.type === "TSModuleDeclaration") {
    if (/^(?:\*\.|\.|#)/.test(name)) return;
    return localTypes(node.start, name);
  }
  const target = resolveSpecifier(aliases, name) ?? name;
  const key = sdk.exec(target)?.[1];
  if (!key) return sdk.test(name) ? localTypes(node.start, name) : undefined;
  return {
    key,
    message: `Use an existing ${key} entry point. Keep the SDK import there.`,
    rule: "sdk-import",
    severity: "error",
    start: node.start,
  };
};

/** A second use in the same file does not add an SDK entry point. */
export const dependencyFindings = (
  { program, comments }: ParseResult,
  aliases: Alias[],
): Finding[] => {
  const imports = mapNotNullish((node: ProgramNode) =>
    dependency(aliases, node),
  );
  const byEntry = uniqueBy((item: Finding) =>
    JSON.stringify([item.rule, item.key]),
  );
  const overrides = comments.flatMap(({ start, value }) => {
    const specifier = directive.exec(value)?.[2];
    if (!specifier) return [];
    const target = resolveSpecifier(aliases, specifier) ?? specifier;
    return /^(?:npm:|jsr:)/.test(target) ? [] : [localTypes(start, specifier)];
  });
  return [...overrides, ...byEntry(imports(nodesOf(program)))];
};
