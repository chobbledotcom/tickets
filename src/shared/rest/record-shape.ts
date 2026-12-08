// effects: pure
/**
 * The row, input, and table shape algebra of an admin record.
 * `record-contract.ts` re-exports every type declared here.
 */

import type { DecodedRowOf, NewRowOf, TableWithId } from "#db/select/tables.ts";

/** The stored shapes one record declaration names. A record that omits a
 * read shape reads its write row.
 *
 * @unread-fields schema-driven: RowOf, InputOf, FullRowOf, ListRowOf, and
 * StateOf read each member through indexed access. */
export type RecordShape = {
  row: { id: number };
  input: unknown;
  fullRow?: { id: number };
  listRow?: unknown;
  state?: unknown;
};

/** Build the shape of one record from its row, input, and optional read and
 * state shapes.
 *
 * @unread-fields schema-driven: defineRecord reads the built shape through
 * RowOf, InputOf, FullRowOf, ListRowOf, and StateOf. */
export type RecordShapeOf<
  Row extends { id: number },
  Input,
  FullRow extends Row = Row,
  State = never,
  ListRow = FullRow,
> = {
  row: Row;
  input: Input;
  fullRow: FullRow;
  listRow: ListRow;
  state: State;
};

declare const declaredRecordShape: unique symbol;

/** Retains the declared shape for type inference. It has no runtime field. */
export interface RecordShapeSource<Shape extends RecordShape> {
  readonly [declaredRecordShape]?: Shape;
}

export type RowOf<Shape extends RecordShape> = Shape["row"];
export type InputOf<Shape extends RecordShape> = Shape["input"];
export type FullRowOf<Shape extends RecordShape> = Shape extends {
  fullRow: infer FullRow extends { id: number };
}
  ? FullRow
  : RowOf<Shape>;
export type ListRowOf<Shape extends RecordShape> = Shape extends {
  listRow: infer ListRow;
}
  ? ListRow
  : FullRowOf<Shape>;
export type StateOf<Shape extends RecordShape> = Shape extends {
  state: infer State;
}
  ? State
  : never;

/** The keys of two rows that both hold. */
type SharedKeys<A, B> = keyof A & keyof B;

/** Whether two rows give each key that they share the same type. */
type Agree<A, B> = [Pick<A, SharedKeys<A, B>>] extends [
  Pick<B, SharedKeys<A, B>>,
]
  ? [Pick<B, SharedKeys<A, B>>] extends [Pick<A, SharedKeys<A, B>>]
    ? true
    : false
  : false;

/** The keys that a value of `T` must hold. */
type RequiredKeys<T> = {
  [Key in keyof T]-?: Record<never, never> extends Pick<T, Key> ? never : Key;
}[keyof T];

/** The tables that a generated write of this record can change. The decoded
 * row of such a table agrees with the row of the record on each shared
 * column. The row of the record holds each column that a new row must give.
 * A record's row can hold values that its reads add, and leave out columns
 * that the table fills. */
export type RecordTableOf<Shape extends RecordShape> = {
  [Name in TableWithId]: Agree<DecodedRowOf<Name>, RowOf<Shape>> extends true
    ? RequiredKeys<NewRowOf<Name>> extends keyof RowOf<Shape>
      ? Name
      : never
    : never;
}[TableWithId];
