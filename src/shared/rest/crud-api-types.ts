// effects: pure
/** The shared types the admin record write path and the JSON door read. */

import type * as v from "valibot";
import type { TxScope } from "#db/client.ts";
import type { AuthSession } from "#routes/auth.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import type {
  AdminApiChild,
  AdminApiCustomRoute,
  AdminApiResource,
} from "#shared/admin-api-resources.ts";
import type { SnakeCased } from "#shared/column-names.ts";
import type { WriteAccess } from "#shared/rest/field-specs.ts";
import type {
  FullRowOf,
  InputOf,
  RecordShape,
  StateOf,
  WriteVerdict,
} from "#shared/rest/record-contract.ts";
import type { AsyncResult } from "#shared/result.ts";
import type { AdminSession } from "#types";

/** Parse or authorization outcome for an API write, with optional HTTP status. */
export type ApiResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly error: string; readonly ok: false; readonly status?: number };

export type AsyncApiResult<T> = ApiResult<T> | Promise<ApiResult<T>>;

/** Extra response fields a record's batched hydration adds, keyed by row id. */
export type HydratedRows = ReadonlyMap<number, Record<string, unknown>>;

/** One side-effect call: the parsed wire body, the post-save `input`, and the
 *  stored `existing` full row on update (null on create). */
export type SideEffectCall<
  Input,
  FullRow,
  CreateBody = Record<string, unknown>,
  UpdateBody = Record<string, unknown>,
> =
  | {
      readonly body: CreateBody;
      readonly existing: null;
      readonly input: Input;
    }
  | {
      readonly body: UpdateBody;
      readonly existing: FullRow;
      readonly input: Input;
    };

/** One write step that runs inside the row's transaction. */
export type PersistStep<Prepared, State> = (
  tx: TxScope,
  id: number,
  value: Prepared,
  state: State | null,
) => Promise<void>;

/** An atomic body-only side effect (for example relationship edges) for a
 *  create or update. `validate` runs before the write to reject or return a
 *  prepared value, and `persist` runs inside the row's transaction. */
export interface CrudSideEffect<
  Prepared,
  State = never,
  Call = SideEffectCall<unknown, unknown>,
> {
  persist: PersistStep<NoInfer<Prepared>, State>;
  validate: (call: Call) => AsyncResult<Prepared>;
}

/** A post-commit hook keyed on the written row's id, for reconciling a derived
 *  table that the transactional statement path otherwise bypasses. */
export interface AfterCommitConfig {
  afterCommit?: (id: number) => Promise<void>;
}

/** A guard run inside the row write's transaction, before the row statement.
 *  A returned message refuses the write and rolls it back. */
export type CheckTxHook<Input> = (
  tx: TxScope,
  id: number,
  input: Input,
) => Promise<string | null>;

/** The body a record's declared schema validates. A record without a declared
 *  schema keeps the server's own parser and the raw body. */
export type WriteBody<Schema> = Schema extends v.GenericSchema
  ? v.InferOutput<Schema>
  : Record<string, unknown>;

/** One write mapper: the validated body and the stored row in, the table input
 *  out. `session` rides along so a field-level gate can refuse per actor. */
export type WriteMapper<Input, Body, Existing> = (
  body: Body,
  existing: Existing,
  session?: AdminSession,
) => AsyncApiResult<Input>;

/** The handlers a record supplies for one declared child surface. Every
 *  declared verb is required: a child without all three is a compile error. */
export interface CrudChildHandlers {
  create: RouteHandlerFn;
  delete: RouteHandlerFn;
  update: RouteHandlerFn;
}

/** The three core domain writes every text-named child resource shares. */
export type TextChildMutations<Parent, Child extends { id: number }> = {
  add: (parent: Parent, text: string) => Promise<unknown>;
  remove: (parent: Parent, child: Child) => Promise<unknown>;
  rename: (parent: Parent, child: Child, text: string) => Promise<unknown>;
};

/** Re-read the parent row from the primary and answer with its JSON envelope. */
export type ParentRowResponder = (
  id: number,
  session: AuthSession,
  status?: number,
) => Promise<Response>;

/** Either ready child handlers, or a builder receiving the parent's
 *  primary-pinned response helper so child writes never re-implement the
 *  parent envelope. */
export type ChildHandlerSource =
  | CrudChildHandlers
  | ((respondParent: ParentRowResponder) => CrudChildHandlers);

/** The handler records a record's JSON config must carry: one entry per child
 *  surface the resource table declares, and one per custom route. */
/* jscpd:ignore-start -- conditional mapped handler type fields */
export type CrudApiHandlers<Entry extends AdminApiResource> =
  (Entry["children"] extends Record<string, AdminApiChild>
    ? {
        childHandlers: {
          [K in keyof NonNullable<Entry["children"]> &
            string]: ChildHandlerSource;
        };
      }
    : { childHandlers?: never }) &
    (Entry["custom"] extends Record<string, AdminApiCustomRoute>
      ? {
          customHandlers: {
            [K in keyof NonNullable<Entry["custom"]> & string]: RouteHandlerFn;
          };
        }
      : { customHandlers?: never });
/* jscpd:ignore-end */

/** The id param a resource's standard single-row verbs address. */
type ResourceIdParam<Entry extends AdminApiResource> = Entry extends {
  readonly idParam: infer Param extends string;
}
  ? Param
  : `${Lowercase<Entry["label"]>}Id`;

/** The `METHOD subpath` keys of a resource's standard single-row verbs. */
type StandardIdRoutes<Entry extends AdminApiResource> =
  | `DELETE :${ResourceIdParam<Entry>}`
  | `GET :${ResourceIdParam<Entry>}`
  | `PUT :${ResourceIdParam<Entry>}`;

/** Every `METHOD subpath` key declared under a resource's `custom` routes. */
type CustomRouteKeys<Entry extends AdminApiResource> = Entry extends {
  readonly custom: Record<string, AdminApiCustomRoute>;
}
  ? {
      [K in keyof Entry["custom"]]: `${Entry["custom"][K]["method"]} ${Entry["custom"][K]["subpath"]}`;
    }[keyof Entry["custom"]]
  : never;

/** Any custom route that collides with a resource's standard verb (never). */
export type ShadowedCustomRoutes<
  Table extends Record<string, AdminApiResource>,
> = {
  [K in keyof Table]: Extract<
    CustomRouteKeys<Table[K]>,
    StandardIdRoutes<Table[K]>
  >;
}[keyof Table];

export type RecordSideEffectCall<
  Entry extends AdminApiResource,
  Shape extends RecordShape,
> = SideEffectCall<
  InputOf<Shape>,
  FullRowOf<Shape>,
  WriteBody<Entry["createBodySchema"]>,
  WriteBody<Entry["updateBodySchema"]>
>;

type RecordUpdate<Entry extends AdminApiResource, Shape extends RecordShape> =
  | {
      existsForUpdate?: never;
      toUpdateInput: WriteMapper<
        InputOf<Shape>,
        WriteBody<Entry["updateBodySchema"]>,
        FullRowOf<Shape>
      >;
      updateFromBody?: never;
    }
  | {
      /** A command reads its row in the transaction. Only a bad body
       *  needs a separate check on the primary. */
      existsForUpdate: (id: number, session: AuthSession) => Promise<boolean>;
      toUpdateInput?: never;
      updateFromBody: (
        id: number,
        body: WriteBody<Entry["updateBodySchema"]>,
      ) => Promise<WriteVerdict<FullRowOf<Shape>>>;
    };

type UpdateFor<
  Entry extends AdminApiResource,
  Shape extends RecordShape,
> = Entry extends { readonly serves: object }
  ? Entry["serves"] extends { readonly update: true }
    ? RecordUpdate<Entry, Shape>
    : { existsForUpdate?: never; toUpdateInput?: never; updateFromBody?: never }
  : RecordUpdate<Entry, Shape>;

/** Configuration for one admin record's JSON API routes. */
export type RecordApiConfig<
  Entry extends AdminApiResource,
  Shape extends RecordShape,
  Prepared = void,
> = CrudApiHandlers<Entry> &
  UpdateFor<Entry, Shape> & {
    authorizeCreate?: (
      body: Record<string, unknown>,
      session: AdminSession,
    ) => ApiResult<void>;
    toCreateInput: WriteMapper<
      InputOf<Shape>,
      WriteBody<Entry["createBodySchema"]>,
      null
    >;
    /** A delete can check the submitted identifier again in its transaction. */
    deleteInput?: (body: Record<string, unknown>) => unknown;
    /** A side effect run around the row write: its `validate` runs before the
     * write, its `persist` inside it. */
    sideEffect?: CrudSideEffect<
      Prepared,
      StateOf<Shape>,
      RecordSideEffectCall<Entry, Shape>
    >;
    hydrate?: (rows: FullRowOf<Shape>[]) => Promise<HydratedRows>;
    /** Custom collection list handler when a resource filters its list directly. */
    list?: RouteHandlerFn;
    /** Prepare the viewer's field rules once for the whole response. */
    response?: (session: AdminSession) => {
      privateKeys?: readonly string[];
      listExtras?: (
        features: WriteAccess["features"],
      ) => Record<string, unknown>;
      project?: (
        row: SnakeCased<FullRowOf<Shape>> & Record<string, unknown>,
      ) => Record<string, unknown>;
    };
    stripKeys?: readonly (keyof SnakeCased<FullRowOf<Shape>>)[];
  };
