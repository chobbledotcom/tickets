/** Default PagePart, collection, and row read resolvers for `buildRecord`. */

import { type PagePart, readPart } from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { recordsOf } from "#db/record-table.ts";
import type { TableHandle, TableWithId } from "#db/select/tables.ts";
import type {
  FullRowOf,
  ListRowOf,
  RecordActor,
  RecordShape,
  RecordSpec,
} from "./record-contract.ts";

/** Read one row by its key from the primary when a write must see its row. */
const defaultPrimaryLoad =
  <FullRow>(table: TableHandle<TableWithId>) =>
  async (id: number): Promise<FullRow | null> =>
    (await recordsOf(table).findPrimary(id)) as FullRow | null;

const defaultPart = <T>(
  explicit: T | undefined,
  hasCustom: boolean,
  table: TableHandle<TableWithId> | undefined,
  fallback: (table: TableHandle<TableWithId>) => unknown,
): T | undefined =>
  explicit ??
  (table !== undefined && !hasCustom ? (fallback(table) as T) : undefined);

export const resolveRecordReads = <Shape extends RecordShape>(
  spec: RecordSpec<Shape, (keyof FullRowOf<Shape> & string) | undefined>,
  declaresNo: (what: string) => () => never,
) => {
  const allPart = defaultPart<() => PagePart<ListRowOf<Shape>[]>>(
    spec.allPart,
    spec.getAll !== undefined || spec.reads?.all !== undefined,
    spec.table,
    (table) => () => recordsOf(table).allPart(),
  );
  const hasCustomOne =
    spec.onePart !== undefined ||
    spec.load !== undefined ||
    spec.reads?.one !== undefined;
  const onePart = defaultPart<
    (id: number, actor?: RecordActor) => PagePart<FullRowOf<Shape> | null>
  >(
    spec.onePart,
    spec.load !== undefined || spec.reads?.one !== undefined,
    spec.table,
    (table) => (id: number) => recordsOf(table).onePart(id),
  );
  const getAll =
    spec.getAll ??
    spec.reads?.all ??
    (allPart === undefined
      ? declaresNo("collection read")
      : () => readPart(allPart()));
  const load =
    spec.load ??
    spec.reads?.one ??
    (onePart === undefined
      ? declaresNo("load read")
      : (id: number, actor?: RecordActor) => readPart(onePart(id, actor)));
  const loadAfterWrite =
    spec.loadAfterWrite ??
    spec.reads?.onePrimary ??
    (spec.table === undefined || hasCustomOne
      ? (id: number) => runWithPrimaryReads(() => load(id))
      : defaultPrimaryLoad<FullRowOf<Shape>>(spec.table));
  return { allPart, getAll, load, loadAfterWrite, onePart };
};
