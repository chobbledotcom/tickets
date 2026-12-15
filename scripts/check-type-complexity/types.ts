// effects: pure

import type {
  ImportDeclaration,
  Node,
  Program,
  TSMappedType,
  TSTypeAliasDeclaration,
  TSTypeParameter,
  TSTypeReference,
} from "npm:oxc-parser@0.132.0";
import { join } from "@std/path";
import { spelling } from "#scripts/check-aliases/bindings.ts";
import { nodesOf, type ProgramNode } from "#scripts/walk-nodes.ts";
import type { Finding } from "./finding.ts";
import { pipelineFindings } from "./types-pipelines.ts";

const inDatabase = /(?:^|\/)src\/shared\/db\//;
const databaseTypes = /^(?:Write|Records|Node|RowOf|DecodedRowOf|NewRowOf)$/;

const fromModule = (
  item: ImportDeclaration,
  file: string,
  database: boolean,
) => {
  const source = item.source.value;
  if (database) {
    return (
      /^#(?:db|shared\/db|src\/shared\/db)\//.test(source) ||
      (source.startsWith(".") && inDatabase.test(join(file, "..", source)))
    );
  }
  return (
    /^(?:valibot|npm:valibot(?:@[^/]+)?)$/.test(source) &&
    item.importKind !== "type"
  );
};

/** A database name must come from the database, not an unrelated library. */
const bindings = (program: Program, file: string, database: boolean) =>
  new Map(
    program.body.flatMap((item): [string, string][] => {
      const declaration =
        item.type === "ExportNamedDeclaration" ? item.declaration : item;
      if (
        database &&
        inDatabase.test(file) &&
        (declaration?.type === "TSTypeAliasDeclaration" ||
          declaration?.type === "TSInterfaceDeclaration")
      ) {
        return [[declaration.id.name, declaration.id.name]];
      }
      if (
        item.type !== "ImportDeclaration" ||
        !fromModule(item, file, database)
      )
        return [];
      return item.specifiers.flatMap((specifier): [string, string][] => {
        if (specifier.type === "ImportNamespaceSpecifier")
          return [[specifier.local.name, "*"]];
        if (
          specifier.type !== "ImportSpecifier" ||
          (!database && specifier.importKind === "type")
        )
          return [];
        return [[specifier.local.name, spelling(specifier.imported)]];
      });
    }),
  );

const syntax = (root: unknown): IteratorObject<Node> =>
  nodesOf(root).filter(
    (node): node is ProgramNode & Node => typeof node.type === "string",
  );

const databaseName = (
  node: Node | null | undefined,
  names: ReadonlyMap<string, string>,
): string | undefined => {
  if (node?.type !== "TSTypeReference") return;
  const name = node.typeName;
  if (name.type === "Identifier") return names.get(name.name);
  if (
    name.type === "TSQualifiedName" &&
    name.left.type === "Identifier" &&
    names.get(name.left.name) === "*"
  )
    return name.right.name;
  return;
};

const wholeUnion = (name: string | undefined) =>
  name === "TableName" || name === "TableWithId";

const broadTable = (
  node: TSTypeReference,
  key: string,
  names: ReadonlyMap<string, string>,
): Finding[] => {
  if (!node.typeArguments) return [];
  const outer = databaseName(node, names);
  if (!outer || !databaseTypes.test(outer)) return [];
  const table = databaseName(node.typeArguments.params[0], names);
  if (!wholeUnion(table)) return [];
  const type = `${outer}<${table}>`;
  return [
    {
      key: `${key}:${type}`,
      message: `${type} expands every table. Use a specific table or pass its name as a type parameter.`,
      rule: "broad-table-type",
      severity: "error",
      start: node.start,
    },
  ];
};

const namedReference = (node: Node, name: string): node is TSTypeReference =>
  node.type === "TSTypeReference" &&
  node.typeName.type === "Identifier" &&
  node.typeName.name === name;

const readonlyWrapper = (alias: TSTypeAliasDeclaration): Finding[] => {
  const type = alias.typeAnnotation;
  if (!alias.typeParameters || !namedReference(type, "Readonly")) return [];
  const shape = type.typeArguments?.params[0];
  if (shape?.type !== "TSTypeLiteral") return [];
  const complex = syntax(shape).some(
    (node) =>
      node.type === "TSFunctionType" ||
      node.type === "TSMethodSignature" ||
      node.type === "TSMappedType" ||
      node.type === "TSConditionalType" ||
      node.type === "TSIndexedAccessType" ||
      (node.type === "TSTypeReference" && !!node.typeArguments),
  );
  if (!complex) return [];
  return [
    {
      key: alias.id.name,
      message: `Use readonly properties on ${alias.id.name} to avoid a mapped type over a complex generic object.`,
      rule: "generic-readonly",
      severity: "warning",
      start: type.start,
    },
  ];
};

const mentions = (root: unknown, key: string) =>
  syntax(root).some((node) => namedReference(node, key));

/** A local lookup such as KindOf<Fields, Key> can hide the Extract. */
const extractParameters = (program: Program) => {
  const lookups = program.body.flatMap((item): [string, number][] => {
    const alias =
      item.type === "ExportNamedDeclaration" ? item.declaration : item;
    if (alias?.type !== "TSTypeAliasDeclaration" || !alias.typeParameters)
      return [];
    const result = alias.typeAnnotation;
    const type =
      result.type === "TSIndexedAccessType" ? result.objectType : result;
    if (!namedReference(type, "Extract")) return [];
    const constraint = type.typeArguments?.params[1];
    const index = alias.typeParameters.params.findIndex((p) =>
      mentions(constraint, p.name.name),
    );
    return index < 0 ? [] : [[alias.id.name, index]];
  });
  return new Map<string, number>([["Extract", 1], ...lookups]);
};

const mappedWarnings = (
  map: TSMappedType,
  key: string,
  names: ReadonlyMap<string, string>,
  params: readonly TSTypeParameter[],
  extracts: ReadonlyMap<string, number>,
): Finding[] => {
  const index = map.key.name;
  const lookup = syntax([map.nameType, map.typeAnnotation]).some((node) => {
    if (node.type !== "TSTypeReference" || node.typeName.type !== "Identifier")
      return false;
    const position = extracts.get(node.typeName.name);
    return (
      position !== undefined &&
      mentions(node.typeArguments?.params[position], index)
    );
  });
  const constraint = map.constraint;
  const parameter =
    constraint.type === "TSTypeReference" &&
    constraint.typeName.type === "Identifier"
      ? constraint.typeName.name
      : undefined;
  const tables =
    wholeUnion(databaseName(constraint, names)) ||
    params.some(
      (p) =>
        p.name.name === parameter &&
        wholeUnion(databaseName(p.constraint, names)),
    );
  const sweep =
    tables &&
    syntax([map.nameType, map.typeAnnotation]).some(
      (node) =>
        node.type === "TSConditionalType" &&
        mentions([node.checkType, node.extendsType], index),
    );
  const start = map.start;
  return [
    ...(lookup
      ? [
          {
            key,
            message: `${key} uses Extract for each mapped key. Index the union once with key remapping.`,
            rule: "mapped-extract",
            severity: "warning" as const,
            start,
          },
        ]
      : []),
    ...(sweep
      ? [
          {
            key,
            message: `${key} tests a condition for each table. Limit the set of tables or index the result once.`,
            rule: "table-sweep",
            severity: "warning" as const,
            start,
          },
        ]
      : []),
  ];
};

const typeUses = (
  owner: Node,
  db: ReadonlyMap<string, string>,
  extracts: ReadonlyMap<string, number>,
): Finding[] => {
  const id = "id" in owner ? owner.id : null;
  const key = id?.type === "Identifier" ? id.name : "module";
  const params =
    "typeParameters" in owner ? (owner.typeParameters?.params ?? []) : [];
  const names = params.some((p) => db.has(p.name.name))
    ? new Map(
        db
          .entries()
          .filter(([name]) => !params.some((p) => p.name.name === name)),
      )
    : db;
  return syntax(owner)
    .flatMap((node) => {
      if (node.type === "TSTypeReference" && names.size)
        return broadTable(node, key, names);
      if (node.type === "TSMappedType")
        return mappedWarnings(node, key, names, params, extracts);
      if (node.type === "TSTypeAliasDeclaration") return readonlyWrapper(node);
      return [];
    })
    .toArray();
};

export const typeFindings = (file: string, program: Program): Finding[] => {
  const db = bindings(program, file, true);
  const extracts = extractParameters(program);
  const pipelines = /(?:^|\/)src\/shared\/(?:validation|rest)\//.test(file)
    ? pipelineFindings(program, bindings(program, file, false))
    : [];
  const types = program.body.flatMap((item) => {
    const owner =
      item.type === "ExportNamedDeclaration" ||
      item.type === "ExportDefaultDeclaration"
        ? item.declaration
        : item;
    if (
      !owner ||
      (!db.size &&
        owner.type !== "TSTypeAliasDeclaration" &&
        owner.type !== "TSInterfaceDeclaration")
    )
      return [];
    if (owner.type === "VariableDeclaration")
      return owner.declarations.flatMap((decl) => typeUses(decl, db, extracts));
    return typeUses(owner, db, extracts);
  });
  return [...pipelines, ...types];
};
