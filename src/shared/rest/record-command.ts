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
  WritesFromRecord,
  WriteVerdict,
} from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

/** Wrap a validator that takes an optional row id as the record's one rule.
 *  The stored row supplies that id on update. */
export const ruleFromValidator =
  <Input, Row extends { id: number }>(
    validate: InputValidator<Input>,
  ): RecordRule<Input, Row> =>
  async (input, stored) => {
    const error = await validate(input, stored?.id);
    return error === null ? okResult(input) : errorResult(error);
  };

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
    : { kind: "refused", message: ruled.error };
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

/** A delete that can refuse: it reads the input and actor the door sent, and
 *  answers a code for each refusal. */
type RefusableDelete<Row, RemoveError extends string> = {
  destroy: (
    row: Row,
    input: unknown,
    actor?: RecordActor,
  ) => Promise<Result<unknown, RemoveError>>;
  message: (error: RemoveError) => string;
  status?: (error: RemoveError) => number | undefined;
};

/** Build a refusal verdict, attaching an HTTP status only when one is set. */
const refusedVerdict = (message: string, status?: number): Refused =>
  status === undefined
    ? { kind: "refused", message }
    : { kind: "refused", message, status };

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
  if (!removed.ok) {
    return refusedVerdict(
      step.message(removed.error),
      step.status?.(removed.error),
    );
  }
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
type SaveWords<Error extends string> = {
  readonly transaction: WriteTransaction;
  /** The operator-facing message for one domain error. */
  readonly message: (error: Error) => string;
  /** One error that means the row is not there, rather than a refusal. */
  readonly notFound?: Error;
};

/** The domain writes of a record whose create and update answer a result. */
type ResultWritesConfig<
  Row,
  Input,
  Error extends string,
  Remove extends DeleteVerdict,
> = SaveWords<Error> & {
  readonly authorizeUpdate?: (
    stored: Row,
    input: Input,
    actor: RecordActor | undefined,
  ) => Promise<Refused | null>;
  readonly create: ResultWrite<Row, [input: Input], Error>;
  /** The verb of the create line. It is "created" by default. */
  readonly createVerb?: string;
  /** A record that no form or API body edits declares none. */
  readonly update?: ResultWrite<Row, [id: number, input: Input], Error>;
  readonly remove: RemoveFromRecord<Row, Remove>;
};

/** What one save reads: the record's facts and its write words. */
type SaveContext<Row, Input, Error extends string> = {
  authorizeUpdate?: (
    stored: Row,
    input: Input,
    actor: RecordActor | undefined,
  ) => Promise<Refused | null>;
  record: RecordWriteFacts<Input, Row>;
  words: SaveWords<Error>;
};

/** One save: its activity verb, its input, the stored row, and its write. */
type SaveStep<Row, Input, Error extends string> = {
  input: Input;
  stored: Row | null;
  verb: string;
  write: ResultWrite<Row, [input: Input], Error>;
};

/** Run one domain write and log its row, in the transaction the record
 *  chose. A written row commits its line. A code answers not-found or the
 *  refusal message. */
const writeLogged = async <Row, Error extends string>(
  words: SaveWords<Error>,
  log: (row: Row, tx?: TxScope) => Promise<unknown>,
  write: (tx?: TxScope) => Promise<Result<Row, Error>>,
): Promise<WriteVerdict<Row>> =>
  RUN_WRITE[words.transaction](async (tx) => {
    const saved = await write(tx);
    if (!saved.ok) {
      return words.notFound === saved.error
        ? { kind: "not-found" as const }
        : { kind: "refused" as const, message: words.message(saved.error) };
    }
    await log(saved.value, tx);
    return { kind: "written" as const, row: saved.value };
  });

/** Run the record's one rule, then the logged domain write. */
const saveRow = <Row, Input, Error extends string>(
  step: SaveStep<Row, Input, Error>,
  { record, words }: SaveContext<Row, Input, Error>,
): Promise<WriteVerdict<Row>> =>
  ruledCommand({
    input: step.input,
    rule: record.rule,
    run: (value) =>
      writeLogged(
        words,
        (row, tx) => record.log(row, step.verb, tx),
        (tx) => step.write(value, tx),
      ),
    stored: step.stored,
  });

/** Load the stored row, then save it. A missing row answers not-found. */
const updateRow = async <Row, Input, Error extends string>(
  update: ResultWrite<Row, [id: number, input: Input], Error>,
  context: SaveContext<Row, Input, Error>,
  call: RowCall<Input>,
): Promise<WriteVerdict<Row>> => {
  const stored = await context.record.load(call.id, call.actor);
  if (stored === null) return { kind: "not-found" };
  const refusal = context.authorizeUpdate
    ? await context.authorizeUpdate(stored, call.input, call.actor)
    : null;
  if (refusal !== null) return refusal;
  const step = {
    input: call.input,
    stored,
    verb: "updated",
    write: (value: Input, tx?: TxScope) => update(call.id, value, tx),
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
    Row,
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
      ...(config.authorizeUpdate === undefined
        ? {}
        : { authorizeUpdate: config.authorizeUpdate }),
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
      create: (input) => saveRow({ ...create, input }, context),
      remove: config.remove(record),
      ...(update === undefined
        ? {}
        : {
            update: (id: number, input: Input, actor?: RecordActor) =>
              updateRow(update, context, { actor, id, input }),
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
export const indexedResultWrites = <Row, Input, Taken extends string>(
  writes: IndexedPair<Row, Input, Taken>,
  words: {
    readonly destroy: (row: Row) => Promise<unknown>;
    readonly message?: (error: Taken | "notFound") => string;
    readonly takenKey: string;
    readonly transaction: WriteTransaction;
  },
) =>
  resultWrites<Row, Input, Taken | "notFound">({
    create: writes.create,
    message: words.message ?? (() => t(words.takenKey)),
    notFound: "notFound",
    remove: removeRow(words.destroy),
    transaction: words.transaction,
    update: writes.update,
  });
