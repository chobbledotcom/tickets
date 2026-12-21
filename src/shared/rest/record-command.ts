/** One command-record write step: run the domain write, refuse with its own
 *  message, or log the written row and answer it. */

import { type TxScope, withTransaction } from "#db/client.ts";
import { t } from "#i18n";
import type {
  DeleteCommand,
  Deleted,
  DeleteVerdict,
  InputValidator,
  Missing,
  RecordActor,
  RecordRule,
  RecordWriteFacts,
  RecordWrites,
  Refused,
  WritePlan,
  WritesFromRecord,
  WriteVerdict,
} from "#shared/rest/record-contract.ts";
import { catchValidationRefusal } from "#shared/rest/write-error.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

/** Prepare any per-call plan, answering its refusal or running `run` with the
 * prepared value. */
export const withPreparedPlan = async <Prepared, State, Input, FullRow, Answer>(
  plan: WritePlan<Prepared, State, Input, FullRow> | undefined,
  value: Input,
  existing: FullRow | null,
  run: (prepared: Prepared) => Promise<Answer>,
): Promise<Answer | Refused> => {
  const prepared = plan?.prepare
    ? await plan.prepare(value, existing)
    : okResult(undefined as Prepared);
  return prepared.ok
    ? run(prepared.value)
    : { kind: "refused", message: prepared.error };
};

/** Wrap a validator that takes an optional row id as the record's one rule.
 *  The stored row supplies that id on update. */
export const ruleFromValidator =
  <Input, Row extends { id: number }>(
    validate: InputValidator<Input>,
    status?: number,
  ): RecordRule<Input, Row> =>
  async (input, stored) => {
    const error = await validate(input, stored?.id);
    if (error === null) return okResult(input);
    return status === undefined
      ? errorResult(error)
      : { ...errorResult(error), status };
  };

export const writeRefusal = (message: string, status?: number): Refused =>
  status === undefined
    ? { kind: "refused", message }
    : { kind: "refused", message, status };

/** Run the record's one rule, then a command that answers its own verdict.
 * The answer is the command's own answers, or the rule's refusal. */
export const ruledCommand = async <
  Row,
  Input,
  Answer extends WriteVerdict<unknown> = WriteVerdict<Row>,
>(config: {
  input: Input;
  run: (value: Input) => Promise<Answer>;
  rule: RecordRule<Input, Row>;
  stored: Row | null;
}): Promise<Answer | Refused> => {
  const ruled = await config.rule(config.input, config.stored);
  return ruled.ok
    ? config.run(ruled.value)
    : writeRefusal(ruled.error, ruled.status);
};

/** The steps one record delete runs. */
type DeleteSteps<Row> = {
  load: (id: number) => Promise<Row | null>;
  destroy: (row: Row) => Promise<unknown>;
  log?: (row: Row) => Promise<unknown>;
};

/** Load one present row, delete it, and answer the verdict. */
export const deleteIfPresent = async <Row>(
  id: number,
  config: DeleteSteps<Row>,
): Promise<Deleted | Missing> => {
  const row = await config.load(id);
  if (row === null) return { kind: "not-found" };
  await config.destroy(row);
  if (config.log) await config.log(row);
  return { kind: "deleted" };
};

/** Build one record's delete command from its load, destroy, and log steps. */
export const deleteCommand =
  <Row>(
    load: (id: number) => Promise<Row | null>,
    destroy: (row: Row) => Promise<unknown>,
    log: (row: Row) => Promise<unknown>,
  ) =>
  (id: number): Promise<Deleted | Missing> =>
    deleteIfPresent(id, { destroy, load, log });

/** Where the activity line of a result write commits. With "shared", one
 *  transaction holds the domain write and its line. With "own", the domain
 *  write commits by itself, and the line follows it. */
type WriteTransaction = "own" | "shared";

const RUN_WRITE: Record<
  WriteTransaction,
  <Answer>(work: (tx?: TxScope) => Promise<Answer>) => Promise<Answer>
> = {
  own: (work) => work(),
  shared: withTransaction,
};

/** The facts a delete reads from its record: the row and its activity line. */
type RemoveFacts<Row> = Pick<RecordWriteFacts<never, Row>, "load" | "log">;

/** One record delete, built from the record's facts. */
type RemoveFromRecord<Row, Answer extends DeleteVerdict> = (
  record: RemoveFacts<Row>,
) => DeleteCommand<Answer>;

/** A delete that always lands: load the row, delete it, and log it. */
export const removeRow =
  <Row>(
    destroy: (row: Row) => Promise<unknown>,
  ): RemoveFromRecord<Row, Deleted | Missing> =>
  (record) =>
  (id, _input, actor) =>
    deleteIfPresent(id, {
      destroy,
      load: (key) => record.load(key, actor),
      log: (row) => record.log(row, "deleted"),
    });

/** The words of the codes that the domain writes of one record answer. Each
 *  write of the record reads the same words, so one code has one answer at
 *  each door. */
export type RefusalWords<Error extends string> = {
  /** The operator-facing message for one code. */
  readonly message: (error: Error) => string;
  /** The one code that means the row is not there. */
  readonly notFound?: NoInfer<Error>;
  /** The HTTP status of one code at both doors. */
  readonly status?: (error: Error) => number | undefined;
};

/** These reasons conflict with a stored record. The other reasons reject the input. */
export const conflictOn =
  <Reason extends string>(...conflicts: Reason[]) =>
  (reason: Reason): number =>
    conflicts.includes(reason) ? 409 : 422;

/** The verdict of one code: not-found, or the refusal with its message and
 *  its status. */
export const refusalVerdict = <Error extends string>(
  words: RefusalWords<Error>,
  error: Error,
): Refused | Missing => {
  if (words.notFound === error) return { kind: "not-found" };
  return writeRefusal(words.message(error), words.status?.(error));
};

/** A delete that can refuse: it reads the input and actor the door sent, and
 *  answers a code for each refusal. */
type RefusableDelete<Row, RemoveError extends string> = {
  destroy: (
    row: Row,
    input: unknown,
    actor?: RecordActor,
  ) => Promise<Result<unknown, RemoveError>>;
} & RefusalWords<RemoveError>;

/** The door's arguments to one command on a stored row. */
type RowCall<Input> = {
  actor: RecordActor | undefined;
  id: number;
  input: Input;
};

/** Run one delete that can refuse, and log the row when it lands. */
const removeOrRefuse = async <Row, RemoveError extends string>(
  record: RemoveFacts<Row>,
  step: RefusableDelete<Row, RemoveError>,
  call: RowCall<unknown>,
): Promise<DeleteVerdict> => {
  const row = await record.load(call.id, call.actor);
  if (row === null) return { kind: "not-found" };
  const removed = await step.destroy(row, call.input, call.actor);
  if (!removed.ok) return refusalVerdict(step, removed.error);
  await record.log(row, "deleted");
  return { kind: "deleted" };
};

/** A delete that can refuse with a code, built from the record's facts. */
export const removeRowOrRefuse =
  <Row, RemoveError extends string>(
    step: RefusableDelete<Row, RemoveError>,
  ): RemoveFromRecord<Row, DeleteVerdict> =>
  (record) =>
  (id, input, actor) =>
    removeOrRefuse(record, step, { actor, id, input });

/** One domain create or update: the saved row, or a code. A shared
 *  transaction hands it the transaction it writes in. */
type ResultWrite<Row, Args extends unknown[], Error extends string> = (
  ...args: [...Args, tx?: TxScope]
) => Promise<Result<Row, Error>>;

/** How one save runs and the words its refusal uses. */
type SaveWords<Error extends string> = RefusalWords<Error> & {
  readonly transaction: WriteTransaction;
};

type ResultUpdate<Row, Input, Error extends string> = (
  id: number,
  input: Input,
  tx?: TxScope,
  actor?: RecordActor,
) => Promise<Result<Row, Error>>;

/** The domain writes of a record whose create and update answer a result. */
type ResultWritesConfig<
  Row,
  Input,
  Error extends string,
  Remove extends DeleteVerdict,
> = SaveWords<Error> & {
  readonly create: ResultWrite<Row, [input: Input], Error>;
  /** The verb of the create line. It is "created" by default. */
  readonly createVerb?: string;
  /** A record that no form or API body edits declares none. */
  readonly update?: ResultUpdate<Row, Input, Error>;
  readonly remove: RemoveFromRecord<Row, Remove>;
};

/** What one save reads: the record's facts and its write words. */
type SaveContext<Row, Input, Error extends string> = {
  record: RecordWriteFacts<Input, Row>;
  words: SaveWords<Error>;
};

/** One save: its activity verb, its input, the stored row, its optional plan,
 *  and its write. */
type SaveStep<Row, Input, Error extends string, Prepared> = {
  input: Input;
  plan?: WritePlan<Prepared, never, Input, Row> | undefined;
  stored: Row | null;
  verb: string;
  write: ResultWrite<Row, [input: Input], Error>;
};

/** One logged domain write: its error words, its activity line, and its write. */
type LoggedWrite<Row, Error extends string> = {
  log: (row: Row, tx?: TxScope) => Promise<unknown>;
  persist?: ((tx: TxScope, row: Row) => Promise<void>) | undefined;
  words: SaveWords<Error>;
  write: (tx?: TxScope) => Promise<Result<Row, Error>>;
};

/** Run one domain write, its optional in-transaction step, and its log. */
const commitWrite = async <Row, Error extends string>(
  op: LoggedWrite<Row, Error>,
  tx?: TxScope,
  afterWrite?: (row: Row) => Promise<void>,
): Promise<WriteVerdict<Row>> => {
  const saved = await op.write(tx);
  if (!saved.ok) return refusalVerdict(op.words, saved.error);
  if (afterWrite) await afterWrite(saved.value);
  await op.log(saved.value, tx);
  return { kind: "written", row: saved.value };
};

/** Run one domain write and log its row, in the transaction the record
 *  chose. A written row commits its line. A code answers not-found or the
 *  refusal message. A transactional validation error answers as a refusal. */
export const writeLogged = <Row, Error extends string>(
  op: LoggedWrite<Row, Error>,
): Promise<WriteVerdict<Row>> => {
  const persist = op.persist;
  return catchValidationRefusal(() =>
    persist
      ? withTransaction((tx) => commitWrite(op, tx, (row) => persist(tx, row)))
      : RUN_WRITE[op.words.transaction]((tx) => commitWrite(op, tx)),
  );
};

/** Run the record's one rule, prepare any plan, then run the logged write. */
const saveRow = <
  Row extends { id: number },
  Input,
  Error extends string,
  Prepared,
>(
  step: SaveStep<Row, Input, Error, Prepared>,
  { record, words }: SaveContext<Row, Input, Error>,
): Promise<WriteVerdict<Row>> =>
  ruledCommand({
    input: step.input,
    rule: record.rule,
    run: (value) =>
      withPreparedPlan(step.plan, value, step.stored, (prepared) => {
        const persist = step.plan?.persist;
        return writeLogged({
          log: (row, tx) => record.log(row, step.verb, tx),
          persist: persist
            ? (tx, row) => persist(tx, row.id, prepared, null)
            : undefined,
          words,
          write: (tx) => step.write(value, tx),
        });
      }),
    stored: step.stored,
  });

/** Load the stored row, then save it. A missing row answers not-found. */
const updateRow = async <
  Row extends { id: number },
  Input,
  Error extends string,
  Prepared,
>(
  update: ResultUpdate<Row, Input, Error>,
  context: SaveContext<Row, Input, Error>,
  call: RowCall<Input> & {
    plan?: WritePlan<Prepared, never, Input, Row> | undefined;
  },
): Promise<WriteVerdict<Row>> => {
  const stored = await context.record.load(call.id, call.actor);
  if (stored === null) return { kind: "not-found" };
  const step: SaveStep<Row, Input, Error, Prepared> = {
    input: call.input,
    plan: call.plan,
    stored,
    verb: "updated",
    write: (value: Input, tx?: TxScope) =>
      update(call.id, value, tx, call.actor),
  };
  return saveRow(step, context);
};

/**
 * The write commands of a record whose domain writes answer a result. The
 * record supplies its load, its one rule, and its activity line, so each
 * command reads them from the one declaration.
 */
export const resultWrites =
  <
    Row extends { id: number },
    Input,
    Error extends string = never,
    Remove extends DeleteVerdict = Deleted | Missing,
  >(
    config: ResultWritesConfig<Row, Input, Error, Remove>,
  ): WritesFromRecord<
    Input,
    Row,
    RecordWrites<Input, Row, WriteVerdict<Row>, WriteVerdict<Row>, Remove>
  > =>
  (record) => {
    const context: SaveContext<Row, Input, Error> = {
      record,
      words: config,
    };
    const update = config.update;
    const create = {
      stored: null,
      verb: config.createVerb ?? "created",
      write: config.create,
    };
    return {
      create: <Prepared = undefined>(
        input: Input,
        plan?: WritePlan<Prepared, never, Input, Row>,
      ) => saveRow({ ...create, input, plan }, context),
      remove: config.remove(record),
      ...(update === undefined
        ? {}
        : {
            update: <Prepared = undefined>(
              id: number,
              input: Input,
              plan?: WritePlan<Prepared, never, Input, Row>,
              actor?: RecordActor,
            ) => updateRow(update, context, { actor, id, input, plan }),
          }),
    };
  };

/** The create and update of a record with one blind index. */
type IndexedPair<Row, Input, Taken extends string> = {
  readonly create: ResultWrite<Row, [input: Input], Taken>;
  readonly update: ResultWrite<
    Row,
    [id: number, input: Input],
    Taken | "notFound"
  >;
};

/** The writes of a record whose one blind index refuses a value another row
 *  holds. The refusal reads the catalog text `takenKey`. The update answers
 *  `notFound` when a parallel delete removed the row, and that answer means
 *  not-found rather than a refusal. */
export const indexedResultWrites = <
  Row extends { id: number },
  Input,
  Taken extends string,
>(
  writes: IndexedPair<Row, Input, Taken>,
  words: {
    readonly destroy: (row: Row) => Promise<unknown>;
    readonly message?: (error: Taken | "notFound") => string;
    readonly status?: (error: Taken | "notFound") => number;
    readonly takenKey: string;
    readonly transaction: WriteTransaction;
  },
) =>
  resultWrites<Row, Input, Taken | "notFound">({
    create: writes.create,
    message: words.message ?? (() => t(words.takenKey)),
    notFound: "notFound",
    remove: removeRow(words.destroy),
    status: words.status ?? (() => 409),
    transaction: words.transaction,
    update: writes.update,
  });

/** The shared-transaction create, update, and refusable delete of a record
 *  whose writes answer domain failure codes from one refusal vocabulary. */
export const sharedResultWrites =
  <Failure extends string>(words: RefusalWords<Failure>) =>
  <Row extends { id: number }, Input>(
    writes: {
      readonly create: ResultWrite<Row, [input: Input], Failure>;
      readonly update: ResultWrite<Row, [id: number, input: Input], Failure>;
    },
    destroyById: (id: number) => Promise<Result<unknown, Failure>>,
  ) =>
    resultWrites<Row, Input, Failure, DeleteVerdict>({
      ...words,
      create: writes.create,
      remove: removeRowOrRefuse<Row, Failure>({
        ...words,
        destroy: (row) => destroyById(row.id),
      }),
      transaction: "shared",
      update: writes.update,
    });
