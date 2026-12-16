/**
 * What a file hands out as a shape, and where that shape's fields start.
 */

import ts from "typescript";
import { uniqueBy } from "#fp";
import { stateCell } from "#scripts/fp.ts";

/** A named declaration whose fields the scan can look up. Every lookup
 * starts from the name. */
export type NamedShape = (
  | ts.ClassDeclaration
  | ts.InterfaceDeclaration
  | ts.TypeAliasDeclaration
) & { name: ts.Identifier };

/** A shape the scan walks: a named one, or an unnamed class reached through
 * the module's default export, whose symbol the export list hands over. */
export type Shape = NamedShape | ts.ClassDeclaration;

/** How a reader reaches an unnamed class. The module's default export is the
 * one slot that holds it, and an import may call it anything. */
export const DEFAULT_REACH = "default";

/** A class counts, because `SafeHtml.html` is reached like any other field.
 * The guard names only the shapes that carry their own name; the walk meets
 * an unnamed class through the export list instead. */
export const isShape = (node: ts.Node): node is NamedShape =>
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  (ts.isClassDeclaration(node) && node.name !== undefined);

/** An export list names a symbol that stands for the declaration, so ask what
 * it stands for before it asks where the declaration was written down. */
export const standsFor = (
  checker: ts.TypeChecker,
  exported: ts.Symbol,
): ts.Symbol =>
  (exported.flags & ts.SymbolFlags.Alias) === 0
    ? exported
    : checker.getAliasedSymbol(exported);

/** Where a symbol was written down. Only this file counts, because a
 * re-export belongs to the file that declares it. */
const declaredIn = (symbol: ts.Symbol, file: string): ts.Declaration[] =>
  (symbol.declarations ?? []).filter(
    (declaration) => declaration.getSourceFile().fileName === file,
  );

/** A shape a file lets other files reach, and the namespaces whose names lead
 * to it. Two namespaces can hold a shape of one name, and `A.Item.value` is a
 * different field from `B.Item.value`, so the owner needs the whole route. */
export interface ExportedShape {
  namespaces: readonly string[];
  shape: Shape;
  symbol: ts.Symbol;
}

/** Every shape a file lets other files reach. The checker answers this, not
 * the `export` keyword on the declaration. That also catches the seven
 * aliases of `settings-helpers.ts`. Those are declared plainly, and a list at
 * the foot of the file exports them. A namespace is a module too, so the walk
 * asks it in turn and keeps its name above every shape it holds. */
export const exportedShapes = (
  checker: ts.TypeChecker,
  container: ts.Symbol,
  file: string,
): ExportedShape[] => {
  const seen = stateCell<ReadonlySet<ts.Symbol>>(new Set());
  const walk = (
    current: ts.Symbol,
    namespaces: readonly string[],
  ): ExportedShape[] => {
    // `namespace Wrapped { export import Self = Wrapped }` exports itself, and
    // the walk would follow that round for ever.
    if (seen.get().has(current)) return [];
    seen.update((visited) => new Set([...visited, current]));
    const entries = checker.getExportsOfModule(current).flatMap((exported) => {
      const symbol = standsFor(checker, exported);
      return declaredIn(symbol, file).map((declaration) => ({
        declaration,
        symbol,
      }));
    });
    const direct = uniqueBy((entry: ExportedShape) => entry.shape)(
      entries.flatMap(({ declaration, symbol }) =>
        isShape(declaration) || ts.isClassDeclaration(declaration)
          ? [{ namespaces, shape: declaration, symbol }]
          : [],
      ),
    );
    const nested = entries.flatMap(({ declaration, symbol }) =>
      ts.isModuleDeclaration(declaration)
        ? walk(symbol, [...namespaces, declaration.name.text])
        : [],
    );
    // `export { Row, Row as PublicRow }` names one declaration twice, and a
    // second walk of it would count every field again.
    return [...direct, ...nested];
  };
  return walk(container, []);
};

/** What a shape is made of. Its type parameters stay out. A constraint such
 * as `<E extends { id: number }>` describes E, and `id` is no field of the
 * shape itself. */
export const shapeBody = (shape: Shape): readonly ts.Node[] =>
  ts.isTypeAliasDeclaration(shape) ? [shape.type] : shape.members;

export const inheritedTypesOf = (shape: Shape): readonly ts.Node[] => {
  if (ts.isTypeAliasDeclaration(shape)) return [];
  return shape.heritageClauses?.flatMap((clause) => clause.types) ?? [];
};

/** Whether a shape takes fields from somewhere else. An alias always does,
 * because anything it is made of can be a type it only names:
 * `StripeRefund = StripeRefundFields` names one, `Omit<Row, "id">` reshapes
 * one, and `PaymentSuccess | PaymentFailure` names two. A class without a
 * base is not one: the walk visits its own members itself. */
export const inheritsFrom = (shape: Shape): boolean =>
  ts.isTypeAliasDeclaration(shape) || shape.heritageClauses !== undefined;
