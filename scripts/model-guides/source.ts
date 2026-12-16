import type { Node } from "npm:oxc-parser@0.132.0";
import { mapNotNullish } from "#fp";
import { firstDuplicateBy } from "#scripts/fp.ts";
import { lineColumnAt } from "#scripts/line-column.ts";
import { type ParsedStatement, parseProgram } from "#scripts/parse-program.ts";

/** One top-level TypeScript declaration that a walkthrough can show. */
export type SourceDefinition = {
  readonly path: string;
  readonly symbol: string;
  readonly line: number;
  readonly text: string;
  readonly signature: string;
};

type Declaration = {
  readonly node: Node;
  readonly start: number;
  readonly end: number;
};

type NamedExport = Extract<ParsedStatement, { type: "ExportNamedDeclaration" }>;

const MAX_SIGNATURE_LINES = 24;

const declarationNames = (node: Node): string[] => {
  if (node.type === "VariableDeclaration") {
    return mapNotNullish((declaration: (typeof node.declarations)[number]) =>
      declaration.id.type === "Identifier" ? declaration.id.name : null,
    )(node.declarations);
  }
  if (
    node.type === "FunctionDeclaration" ||
    node.type === "TSDeclareFunction" ||
    node.type === "ClassDeclaration" ||
    node.type === "TSInterfaceDeclaration" ||
    node.type === "TSTypeAliasDeclaration" ||
    node.type === "TSEnumDeclaration"
  ) {
    return node.id === null ? [] : [node.id.name];
  }
  return [];
};

const declarationEntries = (
  node: Node,
  start: number,
  end: number,
): (readonly [string, Declaration])[] =>
  declarationNames(node).map((name) => [name, { end, node, start }]);

/** The start of a block comment that sits directly above a declaration. */
const docStart = (content: string, start: number): number => {
  const before = content.slice(0, start).trimEnd();
  if (!before.endsWith("*/")) return start;
  const open = before.lastIndexOf("/*");
  return open < 0 ? start : open;
};

const arrowCut = (
  node: Extract<Node, { type: "VariableDeclaration" }>,
): { readonly cut: number; readonly suffix: string } | null => {
  const only = node.declarations.length === 1 ? node.declarations[0] : null;
  if (only?.init?.type !== "ArrowFunctionExpression") return null;
  return {
    cut: only.init.body.start,
    suffix: only.init.body.type === "BlockStatement" ? " { ... }" : " ...",
  };
};

const signatureClip = (
  declaration: Declaration,
): { readonly cut: number; readonly suffix: string } => {
  const { node } = declaration;
  const body =
    node.type === "FunctionDeclaration" && node.body !== null
      ? node.body
      : node.type === "ClassDeclaration"
        ? node.body
        : null;
  if (body !== null) return { cut: body.start, suffix: " { ... }" };
  if (node.type === "VariableDeclaration") {
    const arrow = arrowCut(node);
    if (arrow !== null) return arrow;
  }
  return { cut: declaration.end, suffix: "" };
};

/** The visible part of a declaration. A long body is clipped, but its
 *  fingerprint still covers every character. */
const signatureOf = (content: string, declaration: Declaration): string => {
  const { cut, suffix } = signatureClip(declaration);
  const visible = content.slice(declaration.start, cut).trimEnd();
  const text = `${visible}${suffix}`;
  const lines = text.split("\n");
  if (lines.length <= MAX_SIGNATURE_LINES) return text;
  return `${lines.slice(0, MAX_SIGNATURE_LINES).join("\n")}\n// ...`;
};

const buildDeclarationMap = (
  entries: readonly (readonly [string, Declaration])[],
): ReadonlyMap<string, Declaration> => {
  const duplicate = firstDuplicateBy(
    ([name]: readonly [string, Declaration]) => name,
  )(entries);
  if (duplicate !== undefined) {
    throw new Error(`The source declares ${duplicate} more than once.`);
  }
  return new Map(entries);
};

/** Read one top-level declaration, with the doc comment directly above it.
 *  The symbol must be visible at the top level of this module. */
export const readSourceDefinition = (
  path: string,
  content: string,
  symbol: string,
  detail: "signature" | "declaration" = "signature",
): SourceDefinition => {
  const program = parseProgram(path, content);
  const parts = program.body.map(statementParts);
  const declarations = buildDeclarationMap(
    parts.flatMap((part) => part.declarations),
  );
  const aliases = new Map(parts.flatMap((part) => part.aliases));
  const alias = aliases.get(symbol);
  const found = declarations.get(alias ?? symbol);
  if (found === undefined) {
    throw new Error(`${path} has no top-level declaration named ${symbol}.`);
  }
  const start = docStart(content, found.start);
  const text = content.slice(start, found.end).trimEnd();
  return {
    line: lineColumnAt(content, found.start).line,
    path,
    signature: detail === "declaration" ? text : signatureOf(content, found),
    symbol,
    text,
  };
};

const exportedName = (node: {
  readonly type: "Identifier" | "Literal";
  readonly name?: string;
  readonly value?: string;
}): string => (node.type === "Identifier" ? node.name! : String(node.value));

type StatementParts = {
  readonly aliases: readonly (readonly [string, string])[];
  readonly declarations: readonly (readonly [string, Declaration])[];
};

const namedExportParts = (statement: NamedExport): StatementParts => ({
  aliases:
    statement.source === null
      ? statement.specifiers.map(
          (specifier) =>
            [
              exportedName(specifier.exported),
              exportedName(specifier.local),
            ] as const,
        )
      : [],
  declarations:
    statement.declaration === null
      ? []
      : declarationEntries(
          statement.declaration,
          statement.start,
          statement.end,
        ),
});

const defaultExportParts = (
  statement: Extract<ParsedStatement, { type: "ExportDefaultDeclaration" }>,
): StatementParts => ({
  aliases: [],
  declarations: [
    ...declarationEntries(
      statement.declaration,
      statement.start,
      statement.end,
    ),
    [
      "default",
      {
        end: statement.end,
        node: statement.declaration,
        start: statement.start,
      },
    ],
  ],
});

const statementParts = (statement: ParsedStatement): StatementParts => {
  if (statement.type === "ExportNamedDeclaration") {
    return namedExportParts(statement);
  }
  if (statement.type === "ExportDefaultDeclaration") {
    return defaultExportParts(statement);
  }
  return {
    aliases: [],
    declarations: declarationEntries(statement, statement.start, statement.end),
  };
};
