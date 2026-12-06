import type { Node, Program, TSTypeAnnotation } from "npm:oxc-parser@0.132.0";
import { spelling } from "#scripts/check-aliases/bindings.ts";

export interface SyntaxAlias {
  alias: string;
  fix: string;
  problem: string;
  rule: "alias-export" | "alias-import" | "const-alias" | "type-alias";
  start: number;
  target: string;
}

const PRIMITIVE_TYPE_KEYWORDS = new Set([
  "TSAnyKeyword",
  "TSBigIntKeyword",
  "TSBooleanKeyword",
  "TSNeverKeyword",
  "TSNullKeyword",
  "TSNumberKeyword",
  "TSObjectKeyword",
  "TSStringKeyword",
  "TSSymbolKeyword",
  "TSUndefinedKeyword",
  "TSUnknownKeyword",
  "TSVoidKeyword",
]);

/** TypeScript's JSX runtime contract requires `jsxDEV` and `jsxs` by name. */
const JSX_RUNTIME_FILE = /(^|\/)src\/shared\/jsx\/jsx-runtime\.ts$/;
const JSX_RUNTIME_EXPORTS = new Set(["jsxDEV", "jsxs"]);

const syntaxAlias = (
  rule: SyntaxAlias["rule"],
  start: number,
  alias: string,
  target: string,
  problem: string,
  fix: string,
): SyntaxAlias => ({ alias, fix, problem, rule, start, target });

const topDeclarations = (program: Program): Node[] =>
  program.body.flatMap((statement) => {
    const declaration =
      statement.type === "ExportNamedDeclaration"
        ? statement.declaration
        : statement;
    return declaration === null ? [] : [declaration];
  });

const importAliases = (program: Program): SyntaxAlias[] =>
  program.body.flatMap((statement) => {
    if (statement.type !== "ImportDeclaration") return [];
    return statement.specifiers.flatMap((specifier) => {
      if (specifier.type !== "ImportSpecifier") return [];
      const imported = spelling(specifier.imported);
      const local = specifier.local.name;
      return imported === local
        ? []
        : [
            syntaxAlias(
              "alias-import",
              specifier.start,
              local,
              imported,
              `"${local}" renames the imported ${imported}`,
              `import ${imported} by its own name, or use a namespace import`,
            ),
          ];
    });
  });

const localExportAliases = (file: string, program: Program): SyntaxAlias[] => {
  const isJsxRuntime = JSX_RUNTIME_FILE.test(file);
  return program.body.flatMap((statement) => {
    if (
      statement.type !== "ExportNamedDeclaration" ||
      statement.source !== null
    ) {
      return [];
    }
    return statement.specifiers.flatMap((specifier) => {
      const local = spelling(specifier.local);
      const exported = spelling(specifier.exported);
      if (
        local === exported ||
        (isJsxRuntime && JSX_RUNTIME_EXPORTS.has(exported))
      ) {
        return [];
      }
      return [
        syntaxAlias(
          "alias-export",
          specifier.start,
          exported,
          local,
          `"${exported}" renames ${local}`,
          `export ${local} itself, and let callers use it`,
        ),
      ];
    });
  });
};

const plainTypeTarget = (
  rhs: Extract<Node, { type: "TSTypeAliasDeclaration" }>["typeAnnotation"],
  content: string,
): { kind: "distinct" | "branded"; target: string } | null => {
  if (rhs.type === "TSTypeReference" && rhs.typeArguments === null) {
    return {
      kind: "distinct",
      target: content.slice(rhs.typeName.start, rhs.typeName.end),
    };
  }
  if (PRIMITIVE_TYPE_KEYWORDS.has(rhs.type)) {
    return {
      kind: "branded",
      target: content.slice(rhs.start, rhs.end),
    };
  }
  return null;
};

const repeatsIdentifierType = (
  annotation: Node | null,
  targetName: string,
): boolean =>
  annotation === null ||
  (annotation.type === "TSTypeQuery" &&
    annotation.typeArguments === null &&
    annotation.exprName.type === "Identifier" &&
    annotation.exprName.name === targetName);

const declarationAliases = (
  declaration: Node,
  content: string,
): SyntaxAlias[] => {
  if (
    declaration.type === "TSTypeAliasDeclaration" &&
    declaration.typeParameters === null
  ) {
    const plain = plainTypeTarget(declaration.typeAnnotation, content);
    if (plain === null) return [];
    const name = declaration.id.name;
    return [
      syntaxAlias(
        "type-alias",
        declaration.start,
        name,
        plain.target,
        `"${name}" aliases ${plain.target}`,
        `use ${plain.target} directly, or define a ${plain.kind} type`,
      ),
    ];
  }
  if (
    declaration.type === "VariableDeclaration" &&
    declaration.kind === "const"
  ) {
    return declaration.declarations.flatMap((declarator) => {
      if (
        declarator.id.type !== "Identifier" ||
        declarator.init?.type !== "Identifier"
      ) {
        return [];
      }
      // Oxc's pattern types omit the TypeScript annotation that its parser emits.
      const pattern: { typeAnnotation?: TSTypeAnnotation | null } =
        declarator.id;
      const annotation = pattern.typeAnnotation?.typeAnnotation ?? null;
      if (!repeatsIdentifierType(annotation, declarator.init.name)) return [];
      const alias = declarator.id.name;
      const target = declarator.init.name;
      return [
        syntaxAlias(
          "const-alias",
          declarator.start,
          alias,
          target,
          `"${alias}" aliases ${target}`,
          `use ${target} directly`,
        ),
      ];
    });
  }
  return [];
};

/** Report import aliases, local export renames, plain type aliases, and const aliases. */
export const findSyntaxAliases = (
  file: string,
  program: Program,
  content: string,
): SyntaxAlias[] => [
  ...importAliases(program),
  ...localExportAliases(file, program),
  ...topDeclarations(program).flatMap((declaration) =>
    declarationAliases(declaration, content),
  ),
];
