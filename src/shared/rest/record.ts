/**
 * One admin record, declared once. This module turns the declaration in
 * `record-contract.ts` into the write commands both doors call.
 *
 * A record module imports no template and no route module, so the JSON API
 * bundle never loads a page.
 */

import { logActivity } from "#db/activity-log.ts";
import type { TxScope } from "#db/client.ts";

import { newRecordOf, recordsOf, rowValuesOf } from "#db/record-table.ts";
import type { TableHandle, TableWithId } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { compact } from "#fp";
import type { AdminApiResource } from "#shared/admin-api-resources.ts";
import type { RecordAreaId } from "#shared/admin-surface/ids.ts";
import { fieldsTooLongErrorOrNull } from "#shared/rest/field-caps.ts";
import { withPreparedPlan, writeRefusal } from "#shared/rest/record-command.ts";
import {
  type AdminRecord,
  type AnswersOf,
  type DeleteCommand,
  type DeleteVerdict,
  type FullRowOf,
  type InputOf,
  type RecordActor,
  type RecordAnswers,
  type RecordApiDeclaration,
  type RecordRule,
  type RecordShape,
  type RecordSpec,
  type RecordSurface,
  type RecordWrites,
  type Refused,
  type RowOf,
  recordFieldsOrNull,
  recordSurfaceOf,
  type StateOf,
  type TableFitsRecord,
  type UpdateCommand,
  type WritePlan,
  type WriteVerdict,
} from "#shared/rest/record-contract.ts";
import { checkReviewedEdit } from "#shared/rest/review-edit.ts";
import {
  type JoinWrite,
  refusingCheckTx,
  writeEntity,
} from "#shared/rest/write-entity.ts";
import { catchValidationRefusal } from "#shared/rest/write-error.ts";
import { okResult } from "#shared/result.ts";

export * from "#shared/rest/record-contract.ts";

/** Read one row by its key, from the replica for a page read and from the
 * primary when a write must see its own row. The record's row holds every
 * column of the table, and a record that reads more declares its own load. */
const defaultLoad =
  (primary: boolean) =>
  <FullRow>(table: TableHandle<TableWithId>) =>
  async (id: number, _actor?: RecordActor): Promise<FullRow | null> =>
    (await (primary ? recordsOf(table).findPrimary : recordsOf(table).find)(
      id,
    )) as FullRow | null;

/** The activity line for one named row change. */
export const logNameActivity =
  (activityName: string) =>
  (name: string, verb: string, transaction?: TxScope): Promise<unknown> =>
    logActivity(
      `${activityName} '${name}' ${verb}`,
      undefined,
      undefined,
      transaction,
    );

/** Map one row write to the verdict both doors answer. The optional log runs
 * only for a written row. */
export const answerWrite = <Row>(
  write: () => Promise<Row | null>,
  log?: (row: Row) => Promise<unknown>,
): Promise<WriteVerdict<Row>> =>
  catchValidationRefusal(async (): Promise<WriteVerdict<Row>> => {
    const row = await write();
    if (row === null) return { kind: "not-found" };
    await log?.(row);
    return { kind: "written", row };
  });

/** The API entry a spec declares, or undefined for a page-only record. */
type SpecApi<Spec> = Spec extends {
  readonly api: infer Entry extends AdminApiResource;
}
  ? Entry
  : undefined;

/** The display-name column a spec or definer supplies. */
type SpecNameField<
  Shape extends RecordShape,
  Filled,
  Spec,
> = "nameField" extends Filled
  ? keyof FullRowOf<Shape> & string
  : Spec extends {
        readonly nameField: infer Name extends keyof FullRowOf<Shape> & string;
      }
    ? Name
    : undefined;

/** The spec shape a record definer accepts, minus the fields it fills itself. */
export type RecordSpecInput<
  Shape extends RecordShape,
  Filled extends keyof RecordSpec<Shape>,
  Table extends TableWithId = TableWithId,
> = Omit<
  RecordSpec<
    Shape,
    (keyof FullRowOf<Shape> & string) | undefined,
    RecordAreaId | RecordSurface,
    AdminApiResource | undefined,
    Table
  >,
  Filled
>;

/** Allow `Table` only when its decoded row fits `Shape`. */
type CheckedTable<Shape extends RecordShape, Table extends TableWithId> = [
  Table,
] extends [never]
  ? never
  : TableFitsRecord<Table, Shape> extends true
    ? Table
    : never;

/** The surface declared on a record spec. */
type SpecSurface<Spec> = Spec extends {
  readonly surface: infer Surface extends RecordAreaId | RecordSurface;
}
  ? Surface
  : RecordAreaId | RecordSurface;

/**
 * A function that defines one record of a known shape. `Filled` names the
 * facts the definer supplies itself. Every callback gets full contextual
 * typing from `RecordSpec`, and command answer types derive from `Spec`.
 */
export type RecordDefiner<
  Shape extends RecordShape,
  Filled extends keyof RecordSpec<Shape> = never,
> = <
  Table extends TableWithId = never,
  const Spec extends RecordSpecInput<
    Shape,
    Filled,
    CheckedTable<Shape, NoInfer<Table>>
  > = RecordSpecInput<Shape, Filled, CheckedTable<Shape, NoInfer<Table>>>,
>(
  spec: Spec &
    Pick<RecordSpec<Shape, never, RecordSurface, undefined, Table>, "table">,
) => Omit<
  AdminRecord<
    Shape,
    AnswersOf<Shape, Spec>,
    SpecNameField<Shape, Filled, Spec>,
    SpecSurface<Spec>,
    Table
  >,
  "api"
> &
  RecordApiDeclaration<SpecApi<Spec>>;

/** The input of a record with no domain rule passes unchanged. */
const acceptInput = <Input>(input: Input) => okResult(input);

/**
 * Define one admin record. The returned object carries the single write path
 * both doors call. The first call names the record's shape. The second call
 * reads the declaration, so each command's answer type follows from it.
 */
export const defineRecord = <
  Shape extends RecordShape,
>(): RecordDefiner<Shape> => buildRecord<Shape> as RecordDefiner<Shape>;

/** Build the commands of one record. The answer types are wide here.
 * `defineRecord` narrows them from the declaration: a domain write answers
 * what its commands answer, and a table delete refuses only through
 * `deleteRefusal`, which `removeRow` reads. */
export const buildRecord = <
  Shape extends RecordShape,
  const Surface extends RecordAreaId | RecordSurface =
    | RecordAreaId
    | RecordSurface,
>(
  spec: RecordSpec<
    Shape,
    (keyof FullRowOf<Shape> & string) | undefined,
    Surface
  >,
): AdminRecord<
  Shape,
  RecordAnswers<FullRowOf<Shape>>,
  (keyof FullRowOf<Shape> & string) | undefined,
  Surface
> => {
  type Row = RowOf<Shape>;
  type Input = InputOf<Shape>;
  type FullRow = FullRowOf<Shape>;
  type State = StateOf<Shape>;
  const surface = recordSurfaceOf(spec.surface);
  const fields = recordFieldsOrNull(spec) ?? [];
  const rule: RecordRule<Input, Row> = spec.rule ?? acceptInput;
  const declaresNo = (what: string) => (): never => {
    throw new Error(`The record for ${surface.list} declares no ${what}`);
  };
  const activityName =
    spec.activityName ?? spec.api?.label ?? declaresNo("activity name")();
  const getAll =
    spec.getAll ?? spec.reads?.all ?? declaresNo("collection read");
  const load =
    spec.load ??
    spec.reads?.one ??
    (spec.table === undefined
      ? declaresNo("load read")
      : defaultLoad(false)<FullRow>(spec.table));
  const loadAfterWrite =
    spec.loadAfterWrite ??
    spec.reads?.onePrimary ??
    (spec.table === undefined ? load : defaultLoad(true)<FullRow>(spec.table));
  const storedValues = (row: FullRow): Row =>
    spec.storedValues ? spec.storedValues(row) : row;

  /** The table a generated write needs. A command record can omit it. */
  const requireTable = (): TableHandle<TableWithId> => {
    if (spec.table === undefined) {
      throw new Error(`The record for ${surface.list} declares no table`);
    }
    return spec.table;
  };

  /** The statement builder a generated write uses. */
  type StatementFor<Input> = (
    value: Input,
  ) => SqlStatement | Promise<SqlStatement>;

  /** The activity line every write commits with the row. */
  const logWrite =
    (value: Input, verb: string) => async (tx: TxScope, id: number) => {
      await logActivity(
        `${activityName} '${spec.logName(value)}' ${verb}`,
        spec.linkActivityToRow ? { id } : undefined,
        undefined,
        tx,
      );
    };

  /** The transaction steps a write runs after its row statement: the per-call
   * side effect, the record's join write, its order append, then its log. Only
   * a new row joins the end of its order, so an edit keeps its place. */
  const joinWritesFor = <Prepared>(
    value: Input,
    plan: WritePlan<Prepared, State, Input, FullRow> | undefined,
    prepared: Prepared,
    verb: string,
    creating: boolean,
  ): JoinWrite<State>[] => {
    const persist = plan?.persist;
    const { afterWrite, order } = spec;
    return compact<JoinWrite<State>>([
      persist ? (tx, id, state) => persist(tx, id, prepared, state) : null,
      afterWrite ? (tx, id, state) => afterWrite(tx, id, value, state) : null,
      order && creating
        ? (tx, id) => order.append({ key: id, transaction: tx })
        : null,
      !spec.logAfterCommit ? logWrite(value, verb) : null,
    ]);
  };

  /** The statement builders, plan, and verb one generated write runs. */
  type WriteSteps<Input, Prepared, State> = {
    plan: WritePlan<Prepared, State, Input, FullRow> | undefined;
    statementFor: StatementFor<Input>;
    verb: string;
  };

  /** Run the length caps of the record's fields, then the write command they
   * guard. Both write paths and both doors run this one check. Not async: a
   * write that is missing its table still throws where the caller can catch
   * it. */
  const checked = <Answer>(
    input: Input,
    run: () => Promise<Answer>,
  ): Promise<Answer | Refused> => {
    const message = fieldsTooLongErrorOrNull(fields, input as object);
    return message === null
      ? run()
      : Promise.resolve<Refused>({ kind: "refused", message });
  };

  /** Run the one rule, prepare the plan, then write the row with its joins,
   * order, and log in one transaction. */
  const runWrite = async <Prepared>(
    input: Input,
    existing: FullRow | null,
    steps: WriteSteps<Input, Prepared, State>,
  ): Promise<WriteVerdict<FullRow>> => {
    const ruled = await rule(
      input,
      existing === null ? null : storedValues(existing),
    );
    if (!ruled.ok) return writeRefusal(ruled.error, ruled.status);
    return withPreparedPlan(
      steps.plan,
      ruled.value,
      existing,
      async (prepared) => {
        const verdict = await answerWrite(() =>
          writeEntity<FullRow, State>({
            afterCommit: spec.afterCommit,
            buildStatement: () =>
              Promise.resolve(steps.statementFor(ruled.value)),
            checkTx: checkReviewedEdit(
              requireTable(),
              steps.plan?.reviewedItem,
              refusingCheckTx(steps.plan?.checkTx ?? spec.checkTx, ruled.value),
            ),
            existingId: existing === null ? null : existing.id,
            joinWrites: joinWritesFor(
              ruled.value,
              steps.plan,
              prepared,
              steps.verb,
              existing === null,
            ),
            readBack: loadAfterWrite,
            readState: spec.readState,
            tableName: requireTable().name,
          }),
        );
        if (verdict.kind === "written" && spec.logAfterCommit) {
          await logActivity(
            `${activityName} '${spec.logName(ruled.value)}' ${steps.verb}`,
            spec.linkActivityToRow ? { id: verdict.row.id } : undefined,
          );
        }
        return verdict;
      },
    );
  };

  type LoadedRow = { kind: "not-found" } | { kind: "loaded"; row: FullRow };

  /** Read the row an update or delete works on. A table record reads the
   * primary, so a write sees its own row rather than a stale replica. */
  const loadForWrite = async (
    id: number,
    actor: RecordActor | undefined,
  ): Promise<LoadedRow> => {
    const row =
      spec.table !== undefined || spec.loadAfterWrite !== undefined
        ? await loadAfterWrite(id)
        : await load(id, actor);
    return row === null ? { kind: "not-found" } : { kind: "loaded", row };
  };

  /** Run one update or delete against the row it loaded, or answer not-found. */
  const withWriteRow = async <Answer>(
    id: number,
    actor: RecordActor | undefined,
    run: (row: FullRow) => Promise<Answer>,
  ): Promise<Answer | { kind: "not-found" }> => {
    const current = await loadForWrite(id, actor);
    return current.kind === "not-found" ? current : run(current.row);
  };

  const create: AdminRecord<Shape>["create"] = (input, plan) => {
    const table = requireTable();
    return runWrite(input, null, {
      plan,
      statementFor: (value) =>
        recordsOf(table).insertStatement(
          newRecordOf(table, fields)(value as object),
        ),
      verb: "created",
    });
  };

  const update: AdminRecord<Shape>["update"] = async (id, input, plan, actor) =>
    withWriteRow(id, actor, (existing) => {
      const table = requireTable();
      return runWrite(input, existing, {
        plan,
        statementFor: (value) =>
          recordsOf(table).updateStatement(
            id,
            rowValuesOf(table, value as object),
          ),
        verb: "updated",
      });
    });

  /** Delete one loaded row: re-check it, run the refusal, delete, and log. */
  const removeRow = async (
    id: number,
    input: unknown,
    actor: RecordActor | undefined,
    existing: FullRow,
  ): Promise<DeleteVerdict> => {
    // The confirmation page loaded the row earlier. Re-check it here so a
    // row deleted between that page and this request answers not-found.
    if (spec.table !== undefined && !(await recordsOf(spec.table).has(id))) {
      return { kind: "not-found" };
    }
    const refusal = spec.deleteRefusal
      ? await spec.deleteRefusal(id, actor)
      : null;
    if (refusal !== null) return { kind: "refused", message: refusal };
    if (spec.onDelete) {
      await spec.onDelete(id, input, actor);
    } else {
      await recordsOf(requireTable()).remove(id);
    }
    await logActivity(
      `${activityName} '${spec.nameOf(existing)}' deleted`,
      spec.linkActivityToRow ? { id } : undefined,
    );
    return { kind: "deleted" };
  };

  const remove: DeleteCommand = async (id, input, actor) =>
    withWriteRow(id, actor, (existing) =>
      spec.deleteRow
        ? spec.deleteRow(existing, input, actor)
        : removeRow(id, input, actor, existing),
    );

  /** Domain writes built from the record's facts read its load, its rule, and
   * its activity line here. */
  const write =
    typeof spec.write === "function"
      ? spec.write({
          load,
          log: (row, verb, tx) =>
            logNameActivity(activityName)(spec.nameOf(row), verb, tx),
          rule: (input, stored) =>
            rule(input, stored === null ? null : storedValues(stored)),
        })
      : spec.write;
  /** The domain update, or the error of a record that declares none. */
  const updateOf = (
    declared: RecordWrites<Input, FullRow>,
  ): UpdateCommand<Input, WriteVerdict<FullRow>, never, FullRow> => {
    if (declared.update === undefined) {
      throw new Error(`The record for ${surface.list} declares no update`);
    }
    return declared.update;
  };
  const rawCreate = write === undefined ? create : write.create;
  const rawUpdate: AdminRecord<Shape>["update"] =
    write === undefined
      ? update
      : (id, input, plan, actor) => updateOf(write)(id, input, plan, actor);
  const commands: Pick<AdminRecord<Shape>, "create" | "remove" | "update"> = {
    create: (input, plan, actor) =>
      checked(input, () => rawCreate(input, plan, actor)),
    remove: write === undefined ? remove : write.remove,
    update: (id, input, plan, actor) =>
      checked(input, () => rawUpdate(id, input, plan, actor)),
  };

  return {
    ...spec,
    ...surface,
    ...commands,
    activityName,
    getAll,
    load,
    loadAfterWrite,
    nameField: spec.nameField,
    rule,
  };
};
