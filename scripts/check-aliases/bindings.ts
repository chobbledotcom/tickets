import type { Node, Program, TSTypeAnnotation } from "npm:oxc-parser@0.132.0";
import { unwrapExportDeclaration } from "#scripts/parse-program.ts";

type Space = "type" | "value";

interface Reference {
  name: string;
  path: string;
}

interface ImportTarget extends Reference {
  imported: string;
  source: string;
}

type Binding =
  | { kind: "import"; target: ImportTarget }
  | {
      annotation: Node | null;
      kind: "alias";
      path: string;
      reference: Reference | null;
    };

type Bindings = Record<Space, Map<string, Binding>>;

interface NamedBinding {
  binding: Binding;
  name: string;
  space: Space;
  start: number;
}

interface ExportName {
  exported: string;
  start: number;
}

type FileExport = ExportName &
  (
    | { kind: "local"; reference: Reference | null; spaces: Space[] }
    | { kind: "foreign"; target: string }
  );

export interface ResolvedExport extends ExportName {
  foreign: boolean;
  target: string;
}

export const spelling = (
  node: Extract<Node, { type: "Identifier" | "Literal" }>,
): string => (node.type === "Identifier" ? node.name : String(node.value));

const memberPath = (
  node: Extract<Node, { type: "MemberExpression" | "TSQualifiedName" }>,
  content: string,
): string => {
  if (node.type === "TSQualifiedName") return `.${node.right.name}`;
  const property = content.slice(node.property.start, node.property.end);
  return node.computed ? `[${property}]` : `.${property}`;
};

/** Calls, defaults, and specialisations do not name an unchanged import. */
const referenceOf = (node: Node | null, content: string): Reference | null => {
  if (node === null) return null;
  if (node.type === "Identifier") return { name: node.name, path: "" };
  if (node.type === "TSTypeReference" && node.typeArguments === null) {
    return referenceOf(node.typeName, content);
  }
  if (node.type === "MemberExpression" || node.type === "TSQualifiedName") {
    const root = node.type === "MemberExpression" ? node.object : node.left;
    const reference = referenceOf(root, content);
    if (reference === null) return null;
    return { ...reference, path: reference.path + memberPath(node, content) };
  }
  return null;
};

/** Only plain members retain identity after a destructure. */
const plainName = (node: Node | null, path: string): Reference[] =>
  node?.type === "Identifier" ? [{ name: node.name, path }] : [];

const patternNames = (node: Node): Reference[] => {
  if (node.type === "ObjectPattern") {
    return node.properties.flatMap((property) => {
      if (
        property.type !== "Property" ||
        property.computed ||
        property.key.type !== "Identifier"
      )
        return [];
      return plainName(property.value, `.${property.key.name}`);
    });
  }
  if (node.type === "ArrayPattern") {
    return node.elements.flatMap((element, index) =>
      plainName(element, `[${index}]`),
    );
  }
  return plainName(node, "");
};

// Oxc's pattern types omit the TypeScript annotation that its parser emits.
export const patternTypeAnnotation = (pattern: {
  typeAnnotation?: TSTypeAnnotation | null;
}): Node | null => pattern.typeAnnotation?.typeAnnotation ?? null;

const declaredBindings = (node: Node, content: string): NamedBinding[] => {
  if (node.type === "VariableDeclaration") {
    return node.declarations.flatMap((declaration) => {
      const reference =
        node.kind === "const" ? referenceOf(declaration.init, content) : null;
      return patternNames(declaration.id).map((bound) => ({
        binding: {
          annotation: patternTypeAnnotation(declaration.id),
          kind: "alias",
          path: bound.path,
          reference,
        },
        name: bound.name,
        space: "value",
        start: declaration.start,
      }));
    });
  }
  if (node.type === "TSTypeAliasDeclaration") {
    return [
      {
        binding: {
          annotation: null,
          kind: "alias",
          path: "",
          reference:
            node.typeParameters === null
              ? referenceOf(node.typeAnnotation, content)
              : null,
        },
        name: node.id.name,
        space: "type",
        start: node.start,
      },
    ];
  }
  return [];
};

type BindingEntry = readonly [space: Space, name: string, binding: Binding];

const importEntries = (
  statement: Extract<Node, { type: "ImportDeclaration" }>,
): BindingEntry[] =>
  statement.specifiers.flatMap((specifier) => {
    const named = specifier.type === "ImportSpecifier";
    const imported = named
      ? spelling(specifier.imported)
      : specifier.type === "ImportDefaultSpecifier"
        ? "default"
        : "*";
    const binding: Binding = {
      kind: "import",
      target: {
        imported,
        name: imported === "*" ? specifier.local.name : imported,
        path: "",
        source: statement.source.value,
      },
    };
    const isValue =
      statement.importKind !== "type" &&
      !(named && specifier.importKind === "type");
    return isValue
      ? ([
          ["type", specifier.local.name, binding],
          ["value", specifier.local.name, binding],
        ] as const)
      : ([["type", specifier.local.name, binding]] as const);
  });

const clauseExports = (
  statement: Extract<Node, { type: "ExportNamedDeclaration" }>,
): FileExport[] =>
  statement.specifiers.map((specifier) => {
    const name: ExportName = {
      exported: spelling(specifier.exported),
      start: specifier.start,
    };
    const local = spelling(specifier.local);
    return statement.source !== null
      ? { ...name, kind: "foreign", target: local }
      : {
          ...name,
          kind: "local",
          reference: { name: local, path: "" },
          spaces:
            statement.exportKind === "type" || specifier.exportKind === "type"
              ? ["type"]
              : ["value", "type"],
        };
  });

const statementSummary = (
  statement: Program["body"][number],
  content: string,
): { entries: BindingEntry[]; exports: FileExport[] } => {
  const declaration = unwrapExportDeclaration(statement);
  const declared =
    declaration === null ? [] : declaredBindings(declaration, content);
  const entries: BindingEntry[] = declared.map(
    ({ binding, name, space }) => [space, name, binding] as const,
  );
  if (statement.type === "ExportNamedDeclaration") {
    return {
      entries,
      exports: [
        ...clauseExports(statement),
        ...declared.map(
          ({ name, space, start }): FileExport => ({
            exported: name,
            kind: "local",
            reference: { name, path: "" },
            spaces: [space],
            start,
          }),
        ),
      ],
    };
  }
  // `export *` names no single name, so it cannot rename one. The empty
  // answer also covers plain statements, which export nothing.
  return {
    entries,
    exports:
      statement.type === "ExportDefaultDeclaration"
        ? [
            {
              exported: "default",
              kind: "local",
              reference: referenceOf(statement.declaration, content),
              spaces: ["value"],
              start: statement.start,
            },
          ]
        : [],
  };
};

const bindingsBySpace = (
  entries: readonly BindingEntry[],
  space: Space,
): Map<string, Binding> =>
  new Map(
    entries
      .filter(([entrySpace]) => entrySpace === space)
      .map(([, name, binding]) => [name, binding]),
  );

const sameTarget = (
  left: ImportTarget | null,
  right: ImportTarget | null,
): boolean =>
  left !== null &&
  right !== null &&
  left.source === right.source &&
  left.imported === right.imported &&
  left.path === right.path;

/** Resolve both declaration and clause exports through the same local facts. */
export const resolveExports = (
  program: Program,
  content: string,
): ResolvedExport[] => {
  const imported = program.body.flatMap((statement) =>
    statement.type === "ImportDeclaration" ? importEntries(statement) : [],
  );
  const summaries = program.body.map((statement) =>
    statementSummary(statement, content),
  );
  const allEntries = [
    ...imported,
    ...summaries.flatMap(({ entries }) => entries),
  ];
  const bindings: Bindings = {
    type: bindingsBySpace(allEntries, "type"),
    value: bindingsBySpace(allEntries, "value"),
  };
  const exports = summaries.flatMap((summary) => summary.exports);

  // A cycle has no imported root. The active set belongs to one resolution.
  const resolve = (
    reference: Reference | null,
    space: Space,
    active: ReadonlySet<Binding>,
  ): ImportTarget | null => {
    if (reference === null) return null;
    const binding = bindings[space].get(reference.name);
    if (binding === undefined || active.has(binding)) return null;
    if (binding.kind === "import") {
      return { ...binding.target, path: reference.path };
    }
    const nextActive = new Set([...active, binding]);
    const target = resolve(binding.reference, space, nextActive);
    const annotation = binding.annotation;
    const repeatsTarget =
      annotation === null ||
      (annotation.type === "TSTypeQuery" &&
        annotation.typeArguments === null &&
        sameTarget(
          target,
          resolve(
            referenceOf(annotation.exprName, content),
            "value",
            nextActive,
          ),
        ));
    return target !== null && repeatsTarget
      ? { ...target, path: target.path + binding.path + reference.path }
      : null;
  };

  return exports.flatMap((entry) => {
    const targets =
      entry.kind === "foreign"
        ? [entry.target].filter((target) => target !== entry.exported)
        : entry.spaces.flatMap((space) => {
            const target = resolve(entry.reference, space, new Set());
            if (
              target === null ||
              (target.path === "" && target.name === entry.exported)
            )
              return [];
            return [target.name + target.path];
          });
    return [...new Set(targets)].map((target) => ({
      exported: entry.exported,
      foreign: entry.kind === "foreign",
      start: entry.start,
      target,
    }));
  });
};
