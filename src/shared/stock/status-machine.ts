// effects: pure
/** The shape that the machines of the stock records share. Each record keeps
 *  one `status` column and a revision. An operator fires an event, and a table
 *  of moves says where the event moves each status. A cell that the table
 *  leaves out is a declared refusal. */

import * as v from "valibot";
import { columnName } from "#shared/column-names.ts";
import type { FormParams } from "#shared/form-data.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  atlasMachineFrom,
  factsFromNode,
  type MachineEvent,
  type MachineLayouts,
  type MachineNode,
  machineRep,
  movesIn,
  nodeIdsWhere,
  refusingMove,
} from "#shared/schema-atlas/machine-spec.ts";
import type { AtlasMachine } from "#shared/schema-atlas/types.ts";
import {
  formRevisionOrNull,
  REVISION_FIELD,
  RevisionSchema,
  revisionIsStale,
} from "#shared/stock/revision.ts";

/** The stored column that decides which node a row sits on. */
export type StatusState<Status extends string> = { readonly status: Status };

/** One status with the facts that the rules of its record read. */
export type StatusNode<Status extends string, Facts> = MachineNode<
  StatusState<Status>,
  Status
> &
  Facts;

/** The table of moves of a status machine: each status maps each permitted
 *  event to its one target status. A cell that the table leaves out is a
 *  declared refusal. */
type StatusMoves<Status extends string, Event extends string> = Readonly<
  Record<Status, Readonly<Partial<Record<Event, Status>>>>
>;

/** The write of one status command. It answers the row, or the reason that
 *  it wrote nothing. */
export type StatusMove<Command, Row, Failure extends string> = (
  id: number,
  command: Command,
) => Promise<Result<Row, Failure>>;

/** The facts of one status, by name. Each machine holds `deletable`: an
 *  operator can delete a row in such a status. */
type StatusFacts<FactName extends string> = Readonly<
  Record<FactName | "deletable", boolean>
>;

/** What a status command reads from the stored row before it writes. */
export type StoredStatus<Status extends string> = StatusState<Status> & {
  readonly revision: number;
};

/** The planning surface shared by every status machine: its start status
 *  and its `plan` function. */
export type StatusPlanner<Status extends string, Event extends string> = Pick<
  ReturnType<
    typeof statusMachine<
      readonly [Status, ...Status[]],
      readonly [Event, ...Event[]]
    >
  >,
  "plan" | "start"
>;

/** The failure codes that every status-driven stock delete answers. */
export type StatusDeleteFailure = "notFound" | "not_retired";

/** The failure codes that every status-driven stock transition answers. */
export type StatusTransitionFailure = "notFound" | "refused" | "stale";

/** The HTTP status of each failure code that status transitions share. */
export const STATUS_TRANSITION_FAILURE_STATUS = {
  notFound: 404,
  refused: 409,
  stale: 409,
} as const satisfies Record<StatusTransitionFailure, number>;

/** The HTTP status of each failure code that every stock record shares. */
export const SHARED_STOCK_FAILURE_STATUS = {
  ...STATUS_TRANSITION_FAILURE_STATUS,
  not_retired: 409,
} as const satisfies Record<
  StatusDeleteFailure | StatusTransitionFailure,
  number
>;

/** The machine of one stock record. `atlasId` names the machine on
 *  `/admin/schema`, and `what` names the record in a refusal. `statusIds`
 *  names each status in order, and `start` is the status of a new row.
 *  `facts` gives the default of each fact, and `statusFacts` names the
 *  statuses whose facts differ from the default. */
export const statusMachine = <
  const StatusIds extends readonly [string, ...string[]],
  const EventIds extends readonly [string, ...string[]],
  FactName extends string = never,
>(spec: {
  atlasId: string;
  eventIds: EventIds;
  facts: StatusFacts<FactName>;
  moves: StatusMoves<NoInfer<StatusIds[number]>, NoInfer<EventIds[number]>>;
  start: NoInfer<StatusIds[number]>;
  statusFacts?: Partial<
    Record<NoInfer<StatusIds[number]>, Partial<StatusFacts<NoInfer<FactName>>>>
  >;
  statusIds: StatusIds;
  what: string;
}) => {
  type Status = StatusIds[number];
  type Event = EventIds[number];
  type Facts = StatusFacts<FactName>;
  const StatusSchema = v.picklist(spec.statusIds);
  const nodes: readonly StatusNode<Status, Facts>[] = spec.statusIds.map(
    (status: Status): StatusNode<Status, Facts> => ({
      ...spec.facts,
      id: status,
      reps: [machineRep("stored", { status })],
      ...spec.statusFacts?.[status],
    }),
  );
  const EventSchema = v.picklist(
    spec.eventIds,
    `event must be one of: ${spec.eventIds.join(", ")}`,
  );
  /** The body of a status command: the event, and the revision that the
   *  caller read. */
  const TransitionSchema = v.object({
    event: EventSchema,
    [REVISION_FIELD]: RevisionSchema,
  });
  const reader = movesIn(spec.moves);
  const moveTo = refusingMove(() => reader, spec.what);
  /** The one move for a command. An empty cell names no target, and that
   *  is the declared refusal. */
  const moveOrRefusal = (from: Status, event: Event): Status | "refused" => {
    const target = spec.moves[from][event];
    return target === undefined ? "refused" : target;
  };
  /** The statuses whose node holds one fact. */
  const statusesWhere = (
    holds: (node: StatusNode<Status, Facts>) => boolean,
  ): readonly Status[] => nodeIdsWhere(nodes, holds);
  /** A question about the state of a row that one fact of its node
   *  answers. */
  const where = (holds: (node: StatusNode<Status, Facts>) => boolean) => {
    const statuses = statusesWhere(holds);
    return ({ status }: StatusState<Status>): boolean =>
      statuses.includes(status);
  };
  const deletableStatuses = statusesWhere((node) => node.deletable);
  const eventTargets = Object.fromEntries(
    spec.statusIds.flatMap((from: Status) => Object.entries(spec.moves[from])),
  ) as Readonly<Record<Event, Status>>;
  const events: readonly MachineEvent<StatusState<Status>, Event>[] =
    spec.eventIds.map((id: Event) => ({
      actor: "owner",
      id,
      labelKey: `schema.${spec.atlasId}.edge.${id}`,
      movesMoney: false,
      run: ({ status }) => ({ status: moveTo(status, id) }),
    }));
  return {
    /** The map of the machine on `/admin/schema`. `facts` names each fact
     *  that a status shows. The start status comes from this machine. */
    atlas: (view: {
      facts: readonly (FactName | "deletable")[];
      layouts: MachineLayouts<Status>;
    }): AtlasMachine =>
      atlasMachineFrom(
        {
          events,
          nodeOf: (state: StatusState<Status>) => state.status,
          nodes,
        },
        {
          extraOf: factsFromNode(
            (node: StatusNode<Status, Facts>) =>
              view.facts.map((name) => ({
                labelKey: `schema.${spec.atlasId}.fact.${columnName(name)}`,
                value: node[name] ? "yes" : "no",
              })),
            spec.start,
          ),
          id: spec.atlasId,
          layouts: view.layouts,
        },
      ),
    /** Whether an operator can delete the row in this state. */
    deletable: where((node) => node.deletable),
    /** The statuses in which an operator can delete a row. */
    deletableStatuses,
    EventSchema,
    events,
    /** The events that move a row out of one status, in declaration order.
     *  The page offers one button for each. */
    eventsFrom: (from: Status): Event[] =>
      spec.eventIds.filter((event) => moveOrRefusal(from, event) !== "refused"),
    /** The target status produced by `event`. */
    eventTargetOf: (event: Event): Status => eventTargets[event],
    moveOrRefusal,
    moves: spec.moves,
    nodes,
    /** Plan one status command against the live row. An old revision is
     *  refused before the table of moves is read. */
    plan: (
      stored: StoredStatus<Status>,
      command: v.InferOutput<typeof TransitionSchema>,
    ): Result<StoredStatus<Status>, "refused" | "stale"> => {
      if (revisionIsStale(stored, command.revision)) {
        return errorResult("stale");
      }
      const status = moveOrRefusal(stored.status, command.event);
      return status === "refused"
        ? errorResult("refused")
        : okResult({ revision: stored.revision + 1, status });
    },
    /** The form sends text. The schema of the body checks the read values. */
    readForm: (form: FormParams) =>
      v.safeParse(TransitionSchema, {
        event: form.getString("event"),
        [REVISION_FIELD]: formRevisionOrNull(form),
      }),
    StatusSchema,
    start: spec.start,
    statusesWhere,
    TransitionSchema,
    where,
  };
};
