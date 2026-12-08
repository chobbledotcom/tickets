// effects: pure
/** The shape that the machines of the stock records share. Each record keeps
 *  one `status` column and a revision. An operator fires an event, and a table
 *  of moves says where the event moves each status. A cell that the table
 *  leaves out is a declared refusal. */

import * as v from "valibot";
import type { FormParams } from "#shared/form-data.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  atlasMachineFrom,
  factsFromNode,
  type MachineEvent,
  type MachineLayouts,
  type MachineMoves,
  type MachineNode,
  machineRep,
  movesIn,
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

/** The machine of one stock record. `atlasId` names the machine on
 *  `/admin/schema`, and `what` names the record in a refusal. `facts` gives
 *  the default of each fact that a rule reads. `statuses` names each status
 *  in order, with the facts that differ from the default. */
export const statusMachine = <
  Status extends string,
  const EventIds extends readonly [string, ...string[]],
  FactName extends string,
>(spec: {
  atlasId: string;
  eventIds: EventIds;
  facts: StatusFacts<FactName>;
  moves: MachineMoves<Status, EventIds[number]>;
  statuses: readonly (readonly [
    Status,
    Partial<StatusFacts<NoInfer<FactName>>>?,
  ])[];
  what: string;
}) => {
  type Event = EventIds[number];
  type Facts = StatusFacts<FactName>;
  const nodes = spec.statuses.map(
    ([status, facts]): StatusNode<Status, Facts> => ({
      ...spec.facts,
      id: status,
      reps: [machineRep("stored", { status })],
      ...facts,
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
    const [to = "refused"] = reader.targets(from, event);
    return to;
  };
  /** The statuses whose node holds one fact. */
  const statusesWhere = (
    holds: (node: StatusNode<Status, Facts>) => boolean,
  ): readonly Status[] => nodes.filter(holds).map((node): Status => node.id);
  /** A question about the state of a row that one fact of its node
   *  answers. */
  const where = (holds: (node: StatusNode<Status, Facts>) => boolean) => {
    const statuses = statusesWhere(holds);
    return ({ status }: StatusState<Status>): boolean =>
      statuses.includes(status);
  };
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
     *  that a status shows, and `start` is the status of a new row. */
    atlas: (view: {
      facts: Readonly<
        Record<string, (node: StatusNode<Status, Facts>) => boolean>
      >;
      layouts: MachineLayouts<Status>;
      start: Status;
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
              Object.entries(view.facts).map(([name, holds]) => ({
                labelKey: `schema.${spec.atlasId}.fact.${name}`,
                value: holds(node) ? "yes" : "no",
              })),
            view.start,
          ),
          id: spec.atlasId,
          layouts: view.layouts,
        },
      ),
    /** Whether an operator can delete the row in this state. */
    deletable: where((node) => node.deletable),
    EventSchema,
    events,
    /** The events that move a row out of one status, in declaration order.
     *  The page offers one button for each. */
    eventsFrom: (from: Status): Event[] =>
      spec.eventIds.filter((event) => moveOrRefusal(from, event) !== "refused"),
    moveOrRefusal,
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
    statusesWhere,
    TransitionSchema,
    where,
  };
};
