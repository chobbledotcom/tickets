/**
 * Shared record-seeding primitives for the preview seed command. Every
 * collection lists once, keeps rows whose key already exists, and creates
 * missing rows in order.
 */

import { zip } from "@std/collections/zip";
import type * as v from "valibot";
import { map } from "#fp";
import { mapInOrder, namedStep } from "#scripts/preview/steps.ts";
import {
  type AdminApiTransport,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import type { AdminApiResource } from "#shared/admin-api-resources.ts";
import { firstOf } from "#shared/required-value.ts";

/** One stored row identified by its id and one unique string field. */
export type KeyedRow<Key extends string = "name"> = {
  readonly id: number;
} & Readonly<Record<Key, string>>;

export type SeedLines = { readonly created: string; readonly kept: string };

/** The report line for one seeded record. A created record names the status
 *  that the seed then set it to, when it set one. */
export const warehouseRecordLine = (
  noun: string,
  key: string,
  created: boolean,
  movedTo: string | null,
): string => {
  if (!created) return `${noun} ${key} kept.`;
  return movedTo === null
    ? `${noun} ${key} created.`
    : `${noun} ${key} created and set to ${movedTo}.`;
};

/** The report lines one record makes on its first run and on a later run. */
export const recordLines = (noun: string, key: string): SeedLines => ({
  created: warehouseRecordLine(noun, key, true, null),
  kept: warehouseRecordLine(noun, key, false, null),
});

export type Ensured<Row extends { readonly id: number }> = {
  readonly created: boolean;
  readonly id: number;
  readonly key: string;
  readonly line: string;
  readonly row: Row;
};

/** The report line of each ensured record. */
export const linesOf = map((found: { readonly line: string }) => found.line);

/** Read one named property from an API response envelope. */
export const field =
  <Key extends string>(key: Key) =>
  <Value>(row: Readonly<Record<Key, Value>>): Value =>
    row[key];

/** Index ensured record ids by their seed keys. */
export const ensuredIdByKey = (
  records: readonly { readonly id: number; readonly key: string }[],
): Map<string, number> => new Map(records.map(({ id, key }) => [key, id]));

/** Pair each input spec with its matching ensured record in seed order. */
export const pairEnsured = <Spec, Row extends { readonly id: number }>(
  specs: readonly Spec[],
  ensured: readonly Ensured<Row>[],
): readonly { readonly ensured: Ensured<Row>; readonly spec: Spec }[] =>
  zip(specs, ensured).map(([spec, found]) => ({ ensured: found, spec }));

export type RecordSpec<Row extends { readonly id: number }> = {
  readonly create: () => Promise<Row>;
  readonly key: string;
  readonly lines: SeedLines;
};

export type ListableResource = AdminApiResource & {
  readonly listSchema: v.GenericSchema;
};

type ListAnswer<Entry extends ListableResource> = Awaited<
  ReturnType<typeof adminApiList<Entry>>
>;
type CreateAnswer<Entry extends AdminApiResource> = Awaited<
  ReturnType<typeof adminApiWrite<Entry, "create">>
>;

export type RootItem<Entry extends AdminApiResource> = {
  readonly body: Parameters<typeof adminApiWrite<Entry, "create">>[4];
  readonly key: string;
  readonly lines: SeedLines;
};

/** Ensure every keyed record in one collection: list once, keep each row that
 *  already exists under `keyField`, and create the rest in order. */
export const ensureRecords = async <
  Key extends string,
  Row extends KeyedRow<Key>,
>(
  keyField: Key,
  list: () => Promise<readonly Row[]>,
  specs: readonly RecordSpec<Row>[],
): Promise<Ensured<Row>[]> => {
  const byKey = new Map<string, Row>(
    (await list()).map((row) => [row[keyField], row]),
  );
  return mapInOrder(specs, ({ create, key, lines }) =>
    namedStep(key, async () => {
      const existing = byKey.get(key);
      if (existing !== undefined) {
        return {
          created: false,
          id: existing.id,
          key,
          line: lines.kept,
          row: existing,
        };
      }
      const row = await create();
      return { created: true, id: row.id, key, line: lines.created, row };
    }),
  );
};

/** Ensure one or many keyed records on a root admin API resource. */
export const rootSeeder =
  (transport: AdminApiTransport) =>
  <
    Entry extends ListableResource,
    Key extends string,
    Row extends KeyedRow<Key>,
  >(
    entry: Entry,
    keyField: Key,
    listRows: (answer: ListAnswer<Entry>) => readonly Row[],
    createdRow: (answer: CreateAnswer<Entry>) => Row,
  ) => {
    const many = (
      items: readonly RootItem<Entry>[],
      verify?: (row: Row) => void,
    ): Promise<Ensured<Row>[]> =>
      ensureRecords(
        keyField,
        async () => listRows(await adminApiList(transport, entry)),
        items.map(({ body, key, lines }) => ({
          create: async () => {
            const row = createdRow(
              await adminApiWrite(transport, entry, "create", undefined, body),
            );
            verify?.(row);
            return row;
          },
          key,
          lines,
        })),
      );
    const one = async (item: RootItem<Entry>): Promise<Ensured<Row>> =>
      firstOf(await many([item]), `Seeding ${item.key} returned no row`)[0];
    return { many, one };
  };

export type RootSeeder = ReturnType<typeof rootSeeder>;
