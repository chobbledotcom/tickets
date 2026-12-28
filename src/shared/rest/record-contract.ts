// effects: pure
/**
 * The one admin record contract: its storage, its single write rule, its
 * lifecycle hooks, its commands, and the page route that declares its
 * audience. The implementation is in `record.ts`.
 */

import type { TransactionStateReader, TxScope } from "#db/client.ts";
import type { PagePart } from "#db/fill-together.ts";
import type { OrderedCollection } from "#db/ordered-collection.ts";
import type { TableHandle, TableWithId } from "#db/select/tables.ts";
import type { AuthSession } from "#features/auth.ts";
import type { AdminApiResource } from "#shared/admin-api-resources.ts";
import type {
  AdminDestinationId,
  RecordAreaId,
} from "#shared/admin-surface/ids.ts";
import type {
  AfterCommitConfig,
  CheckTxHook,
  PersistStep,
} from "#shared/rest/crud-api-types.ts";
import type { FieldSpecs } from "#shared/rest/field-specs.ts";
import type {
  FullRowOf,
  InputOf,
  ListRowOf,
  RecordShape,
  RecordShapeSource,
  RowOf,
  StateOf,
} from "#shared/rest/record-shape.ts";
import type { RecordSurface } from "#shared/rest/record-surface.ts";
import type { AsyncResult } from "#shared/result.ts";

export type {
  FullRowOf,
  InputOf,
  ListRowOf,
  RecordShape,
  RecordShapeOf,
  RecordShapeSource,
  RowOf,
  StateOf,
  TableFitsRecord,
} from "#shared/rest/record-shape.ts";
export {
  jsonAudienceFor,
  type RecordSurface,
  recordPageIds,
  recordSurfaceOf,
} from "#shared/rest/record-surface.ts";

/** The request actor a door hands a record whose read or write needs it. A
 * per-user row or a secret read uses the session at its boundary. */
export type RecordActor = { session: AuthSession };

/** A write that stored its row. */
export type Written<Row> = { kind: "written"; row: Row };

/** A delete that removed its row. */
export type Deleted = { kind: "deleted" };

/** A command a domain rule refused. A page and the JSON API answer it with the
 * same text. `status` overrides the JSON API's default 400 when set. */
export type Refused = { kind: "refused"; message: string; status?: number };

/** A command whose row is not there. */
export type Missing = { kind: "not-found" };

/** Every answer one write command can give. A command that cannot refuse, or
 * cannot miss its row, declares the narrower union it does give. */
export type WriteVerdict<Row> = Written<Row> | Refused | Missing;

/** Every answer one delete command can give. */
export type DeleteVerdict = Deleted | Refused | Missing;

/** A command that takes the record's arguments and the request actor. */
type ActorCommand<Args extends unknown[], Answer> = (
  ...args: [...Args, actor?: RecordActor]
) => Promise<Answer>;

/** One read by key, for a page, the JSON API, and the delete confirmation. */
export type LoadCommand<FullRow> = ActorCommand<[id: number], FullRow | null>;

/** One read of the row a write just committed. */
export type LoadAfterWriteCommand<FullRow> = (
  id: number,
) => Promise<FullRow | null>;

/** One collection read. */
export type GetAllCommand<ListRow> = ActorCommand<[], ListRow[]>;

/** A generated command that also takes the record's per-call plan. */
type PlannedCommand<
  Args extends unknown[],
  Answer,
  State,
  Input = unknown,
  FullRow = unknown,
> = <Prepared = undefined>(
  ...args: [
    ...Args,
    plan?: WritePlan<Prepared, State, Input, FullRow>,
    actor?: RecordActor,
  ]
) => Promise<Answer>;

/** One domain create, carrying the same optional plan and actor as the record. */
export type WriteCommand<
  Input,
  Answer,
  State = never,
  FullRow = unknown,
> = PlannedCommand<[input: Input], Answer, State, Input, FullRow>;

/** One domain update, carrying the same optional plan and actor as the record. */
export type UpdateCommand<
  Input,
  Answer,
  State = never,
  FullRow = unknown,
> = PlannedCommand<[id: number, input: Input], Answer, State, Input, FullRow>;

/** One domain delete. */
export type DeleteCommand<Answer extends DeleteVerdict = DeleteVerdict> =
  ActorCommand<[id: number, input?: unknown], Answer>;

/** The answers one record's three commands give. A record's declaration
 * narrows them, so a door never handles an answer its record cannot give.
 *
 * @unread-fields schema-driven: AdminRecord types its create, update, and
 * remove commands through indexed access on its answers. */
export type RecordAnswers<FullRow> = {
  readonly create: WriteVerdict<FullRow>;
  readonly remove: DeleteVerdict;
  readonly update: WriteVerdict<FullRow>;
};

/** The three domain commands of a record whose writes go through a domain
 * boundary rather than its table statement. Each command can declare the
 * narrower answers it gives. */
export type RecordWrites<
  Input,
  FullRow,
  Create extends WriteVerdict<FullRow> = WriteVerdict<FullRow>,
  Update extends WriteVerdict<FullRow> = WriteVerdict<FullRow>,
  Remove extends DeleteVerdict = DeleteVerdict,
> = {
  readonly create: WriteCommand<Input, Create, never, FullRow>;
  readonly remove: DeleteCommand<Remove>;
  /** A record that no form or API body edits declares none. */
  readonly update?: UpdateCommand<Input, Update, never, FullRow>;
};

/** The facts a record gives its built write commands: its read by key, its
 *  one rule, and its activity line. */
export type RecordWriteFacts<Input, FullRow> = {
  readonly load: LoadCommand<FullRow>;
  readonly log: (row: FullRow, verb: string, tx?: TxScope) => Promise<unknown>;
  readonly rule: RecordRule<Input, FullRow>;
};

/** Write commands that a record builds from its own facts. */
export type WritesFromRecord<
  Input,
  FullRow,
  Writes extends RecordWrites<Input, FullRow> = RecordWrites<Input, FullRow>,
> = (facts: RecordWriteFacts<Input, FullRow>) => Writes;

/** The guard a JSON delete answers beyond the confirmation check. */
export type DeleteRefusal = (
  id: number,
  actor?: RecordActor,
) => Promise<string | null>;

/** A refusable delete for a table record that owns its guard and log. */
export type TableRemoveCommand<FullRow> = (
  row: FullRow,
  input: unknown,
  actor?: RecordActor,
) => Promise<Deleted | Refused>;

/** Whether `Spec` declares a non-undefined value at `Key`. */
type HasMethod<Spec, Key extends string> = Key extends keyof Spec
  ? NonNullable<Spec[Key]> extends never
    ? false
    : true
  : false;

/** The write commands a spec declares, unwrapped from a record-facts builder. */
type SpecWrites<Spec> = Spec extends {
  readonly write: (...args: never[]) => infer Built;
}
  ? Built
  : Spec extends { readonly write: infer Direct }
    ? Direct
    : never;

/** The answer one declared write command gives, or `Fallback` when absent. */
type CommandAnswer<
  Writes,
  Key extends string,
  Limit,
  Fallback extends Limit,
> = [Writes] extends [never]
  ? Fallback
  : Writes extends {
        readonly [K in Key]: (
          ...args: never[]
        ) => Promise<infer Answer extends Limit>;
      }
    ? Answer
    : Fallback;

/** The answers a record gives, derived from its declared spec.
 *
 * @unread-fields schema-driven: defineRecord passes the declared answers to
 * AdminRecord, which reads each command answer through indexed access. */
export type AnswersOf<Shape extends RecordShape, Spec> = {
  readonly create: CommandAnswer<
    SpecWrites<Spec>,
    "create",
    WriteVerdict<FullRowOf<Shape>>,
    WriteVerdict<FullRowOf<Shape>>
  >;
  readonly remove: CommandAnswer<
    SpecWrites<Spec>,
    "remove",
    DeleteVerdict,
    HasMethod<Spec, "deleteRefusal"> extends true
      ? DeleteVerdict
      : HasMethod<Spec, "deleteRow"> extends true
        ? DeleteVerdict
        : Deleted | Missing
  >;
  readonly update: CommandAnswer<
    SpecWrites<Spec>,
    "update",
    WriteVerdict<FullRowOf<Shape>>,
    WriteVerdict<FullRowOf<Shape>>
  >;
};

/** A per-call extra step for a write that carries side data (the listing's
 * group and option edges). `prepare` runs before the row statement and can
 * refuse the whole write. `persist` runs in the row's transaction, before the
 * record's own `afterWrite`. */
export type WritePlan<
  Prepared,
  State = never,
  Input = unknown,
  FullRow = unknown,
> = {
  /** A guard for this call, run inside the transaction before the row
   * statement. Overrides the record's `checkTx` when present. */
  checkTx?: (tx: TxScope, id: number) => Promise<string | null>;
  prepare?: (input: Input, existing: FullRow | null) => AsyncResult<Prepared>;
  persist?: PersistStep<Prepared, State>;
};

/** A validator that answers the message a value fails with, or null. */
export type InputValidator<Input> = (
  input: Input,
  id?: number,
) => Promise<string | null>;

/** The one write rule. `input` is what the caller sent, already converted to
 * the record's input shape at the door. `stored` is the stored row on update
 * and null on create. The rule normalizes the input, or refuses it with the
 * text both doors answer. */
export type RecordRule<Input, Row> = (
  input: Input,
  stored: Row | null,
) => AsyncResult<Input>;

/** One ordered collection's create-time append. */
export type RecordOrder = Pick<OrderedCollection<"id", undefined>, "append">;

/** The fields of a record: its own list, or the list its API entry writes.
 *  Null means the record declares no field list, which a record with its own
 *  write shape can do. */
export const recordFieldsOrNull = (
  spec: Pick<RecordSpec<RecordShape>, "api" | "fields">,
): FieldSpecs | null => spec.fields ?? spec.api?.fields ?? null;

/**
 * The declaration of one admin record.
 *
 * `Shape.row` is the stored row the table writes. `Shape.fullRow` is the row
 * the pages and the API read back. It differs from the write row only when a
 * read joins extra columns. `Shape.state` is the narrow pre-update state a
 * transactional hook needs.
 */
export interface RecordSpec<
  Shape extends RecordShape,
  NameField extends
    | (keyof FullRowOf<Shape> & string)
    | undefined = keyof FullRowOf<Shape> & string,
  Surface extends RecordAreaId | RecordSurface = RecordAreaId | RecordSurface,
  Entry extends AdminApiResource | undefined = AdminApiResource | undefined,
  Table extends TableWithId = TableWithId,
> extends AfterCommitConfig {
  /** The words the activity log uses for this record. A record with an API
   * entry that names it the same way leaves this out: the entry's label is
   * the name. A record with no entry, or a different name, states it. */
  readonly activityName?: string;
  /** A join write inside the row write's transaction. Runs before the order
   * append and the activity log. */
  readonly afterWrite?: (
    tx: TxScope,
    id: number,
    input: InputOf<Shape>,
    state: StateOf<Shape> | null,
  ) => Promise<void>;
  readonly allPart?: () => PagePart<ListRowOf<Shape>[]>;
  /* jscpd:ignore-start -- flat optional record contract property list */
  /** The admin API entry: its path, envelopes, and wire schemas. Absent for a
   * page-only record. */
  readonly api?: Entry;
  /** A guard inside the row write's transaction, before the row statement. */
  readonly checkTx?: CheckTxHook<InputOf<Shape>>;
  /** Why the stored row cannot be deleted now, or null when it can. The
   * pages read it. The delete action shows only for a row that it lets go.
   * The delete page shows the reason in place of its form. The delete
   * command of the record still refuses inside its own write. */
  readonly deleteBlock?: (row: FullRowOf<Shape>) => string | null;
  /** A refusal the JSON delete answers beyond the confirmation check. The
   * page can declare its own pre-render guard. */
  readonly deleteRefusal?: DeleteRefusal;
  /** A refusable delete for a table record whose guard and log belong inside
   * its own transaction. */
  readonly deleteRow?: TableRemoveCommand<FullRowOf<Shape>>;
  /** The declared fields, when the API entry declares none. A generated
   * create starts from their defaults for the fields that its input leaves
   * out. Both doors refuse a text past the cap of its field, before the rule
   * and before a declared write command. */
  readonly fields?: FieldSpecs;
  readonly getAll?: GetAllCommand<ListRowOf<Shape>>;
  /** Link create/update log entries to the row (the listing log does). */
  readonly linkActivityToRow?: boolean;
  /** Read one row for a page, the API, and the delete confirmation. */
  readonly load?: LoadCommand<FullRowOf<Shape>>;
  /** Read a just-committed row back. Pinned to the primary by default. */
  readonly loadAfterWrite?: LoadAfterWriteCommand<FullRowOf<Shape>>;
  /* jscpd:ignore-end */
  /** Log after the row transaction commits. A failed log must not undo a
   * committed listing. */
  readonly logAfterCommit?: boolean;
  /** The display name to log, taken from the input the write just made. An
   * update input carries the values the row now holds. */
  readonly logName: (input: InputOf<Shape>) => string;
  /** The display-name column, for the JSON delete confirmation. */
  readonly nameField?: NameField;
  /** The message key of the name a delete confirmation page asks for. */
  readonly nameLabel?: string;
  /** The row's display name: the delete confirmation and the activity log. */
  readonly nameOf: (row: RowOf<Shape>) => string;
  /** The delete itself. Defaults to deleting the table row. */
  readonly onDelete?: (
    id: number,
    input: unknown,
    actor?: RecordActor,
  ) => Promise<unknown>;
  readonly onePart?: (
    id: number,
    actor?: RecordActor,
  ) => PagePart<FullRowOf<Shape> | null>;
  /** The create-time order append. Inside the row write's transaction, so a
   * row never exists unplaced. */
  readonly order?: RecordOrder;
  /** Read the narrow pre-update state `afterWrite` and `checkTx` need. */
  readonly readState?: TransactionStateReader<StateOf<Shape>>;
  /** The three reads the record serves, when its db module exports them
   *  together. A record can name one read directly instead. */
  readonly reads?: {
    readonly all: GetAllCommand<ListRowOf<Shape>>;
    readonly one?: LoadCommand<FullRowOf<Shape>>;
    readonly onePrimary?: LoadAfterWriteCommand<FullRowOf<Shape>>;
  };
  /** The one write rule. Both doors run it before any write. A record with no
   * domain rule declares none, and its input passes unchanged. */
  readonly rule?: RecordRule<InputOf<Shape>, RowOf<Shape>>;
  /** The record page a save lands on, when it differs from the collection's
   * declared `afterSave`. */
  readonly saveLanding?: AdminDestinationId;
  /** What the write rule sees as the stored row. Defaults to the read row. */
  readonly storedValues?: (row: FullRowOf<Shape>) => RowOf<Shape>;
  /** Where the record lives: the record area that declares its routes and
   * its audience, or the route ids of a record outside a record area. */
  readonly surface: Surface;
  /** The table that the generated writes change. */
  readonly table?: TableHandle<Table>;
  /** A record whose writes go through a domain boundary rather than its table
   * statement gives its three commands here. Each command applies `rule`
   * itself, so the one rule still holds at both doors. Commands built from
   * the record's facts get `rule` from the record. */
  readonly write?:
    | RecordWrites<InputOf<Shape>, FullRowOf<Shape>>
    | WritesFromRecord<InputOf<Shape>, FullRowOf<Shape>>;
}

type RecordApiSlot<Entry extends AdminApiResource | undefined> = Pick<
  RecordSpec<RecordShape, never, RecordSurface, Entry>,
  "api"
>;

/** A record with a JSON resource must declare its API entry. */
export type RecordApiDeclaration<Entry extends AdminApiResource | undefined> =
  RecordApiSlot<Entry> &
    (undefined extends NoInfer<Entry>
      ? unknown
      : Required<RecordApiSlot<NoInfer<Entry>>>);

/** One admin record, with its write commands. `Answers` is what its
 * declaration says each command can answer. `Surface` is the declared home:
 * an area id, or the ids of a record outside a record area. */
export interface AdminRecord<
  Shape extends RecordShape,
  Answers extends RecordAnswers<FullRowOf<Shape>> = RecordAnswers<
    FullRowOf<Shape>
  >,
  NameField extends (keyof FullRowOf<Shape> & string) | undefined =
    | (keyof FullRowOf<Shape> & string)
    | undefined,
  Surface extends RecordAreaId | RecordSurface = RecordAreaId | RecordSurface,
  Table extends TableWithId = TableWithId,
> extends RecordSpec<
      Shape,
      NameField,
      Surface,
      AdminApiResource | undefined,
      Table
    >,
    RecordShapeSource<Shape>,
    RecordSurface {
  /** The words the activity log uses: the declared name, else the label of
   * the API entry. */
  readonly activityName: string;
  readonly create: WriteCommand<
    InputOf<Shape>,
    Answers["create"],
    StateOf<Shape>,
    FullRowOf<Shape>
  >;
  readonly getAll: GetAllCommand<ListRowOf<Shape>>;
  readonly load: LoadCommand<FullRowOf<Shape>>;
  readonly loadAfterWrite: LoadAfterWriteCommand<FullRowOf<Shape>>;
  /** The display-name column. Undefined on a page-only record with no JSON
   *  API, which the API record type then excludes. */
  readonly nameField: NameField;
  readonly remove: DeleteCommand<Answers["remove"]>;
  /** @unread-fields schema-driven: recordPages and recordApi read the record
   * rule through the page and JSON doors. */
  readonly rule: RecordRule<InputOf<Shape>, RowOf<Shape>>;
  readonly update: UpdateCommand<
    InputOf<Shape>,
    Answers["update"],
    StateOf<Shape>,
    FullRowOf<Shape>
  >;
}
