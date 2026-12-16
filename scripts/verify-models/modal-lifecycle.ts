import { iterateUntil } from "#fp";
import {
  corruptOneFact,
  integerFields,
  modelDataFor,
  type TlaFact,
} from "#scripts/verify-models/data.ts";
import { matrixModule } from "#scripts/verify-models/modal-lifecycle-matrix.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type ModalEvent,
  type ModalState,
  transitionModals,
} from "#src/ui/client/admin/modal-state.ts";

/** Three window identities expose relative survivor order after close.
 * Diagonal points keep the geometry product small. */
const KEYS = ["a", "b", "c"] as const;
const size = { height: 2, width: 2 };
const point = (position: number) => ({ left: position, top: position });
const viewport = (limit: number) => ({ height: limit + 2, width: limit + 2 });

/** The selected events keep three keys for survivor order, two open points
 * for a, one drag clamp, one restore clamp, and one resize clamp. */
export const modalEvents: readonly ModalEvent[] = [
  { key: "a", point: point(0), type: "open" },
  { key: "a", point: point(2), type: "open" },
  { key: "a", type: "raise" },
  { key: "a", type: "close" },
  { key: "a", type: "minimise" },
  { key: "a", size, type: "restore", viewport: viewport(0) },
  { key: "a", point: point(3), size, type: "move", viewport: viewport(2) },
  { key: "b", point: point(0), type: "open" },
  { key: "b", type: "close" },
  { key: "c", point: point(0), type: "open" },
  { key: "c", type: "close" },
  {
    sizes: new Map(KEYS.map((key) => [key, size])),
    type: "resize",
    viewport: viewport(0),
  },
];

const SNAPSHOT_FIELDS = [
  "aPoint",
  "aRank",
  "aSaved",
  "bPoint",
  "bRank",
  "bSaved",
  "cRank",
] as const;
const snapshotFields = integerFields(SNAPSHOT_FIELDS);
export type ModalSnapshot = TlaFact<typeof snapshotFields>;

const eventFields = {
  event: "Int",
  input: "Int",
  key: "Str",
  kind: "Str",
  limit: "Int",
} as const;

const nodeFields = { ...snapshotFields, id: "Int" } as const;
const edgeFields = { event: "Int", source: "Int", target: "Int" } as const;
export type ModalNode = TlaFact<typeof nodeFields>;
export type ModalInput = TlaFact<typeof eventFields>;
export type ModalEdge = TlaFact<typeof edgeFields>;

const diagonal = (value: { left: number; top: number }): number => {
  if (value.left !== value.top)
    throw new Error("Modal domain left its diagonal");
  return value.left;
};

const modalLocation = (states: readonly ModalState[], key: string) => {
  const state = states.find((current) => current.key === key);
  return {
    point: state ? diagonal(state.point) : -1,
    rank: state ? states.indexOf(state) + 1 : 0,
    saved: state?.expandedPoint ? diagonal(state.expandedPoint) : -1,
  };
};

export const modalSnapshot = (states: readonly ModalState[]): ModalSnapshot => {
  const a = modalLocation(states, "a");
  const b = modalLocation(states, "b");
  const c = modalLocation(states, "c");
  if (states.some((state) => !KEYS.some((key) => state.key === key))) {
    throw new Error("Unknown modal identity in finite domain");
  }
  if (
    states.length !==
    Number(a.rank > 0) + Number(b.rank > 0) + Number(c.rank > 0)
  ) {
    throw new Error("Duplicate modal identity in finite domain");
  }
  if (c.saved !== -1 || c.point !== (c.rank === 0 ? -1 : 0)) {
    throw new Error("Stack-only modal changed its fixed expanded position");
  }
  return {
    aPoint: a.point,
    aRank: a.rank,
    aSaved: a.saved,
    bPoint: b.point,
    bRank: b.rank,
    bSaved: b.saved,
    cRank: c.rank,
  };
};

/** The explicit return type makes a new unhandled event a compile error. */
const eventInputs = (event: ModalEvent): Omit<ModalInput, "event" | "kind"> => {
  switch (event.type) {
    case "open":
    case "move":
    case "restore":
      return {
        input: event.type === "restore" ? -1 : diagonal(event.point),
        key: event.key,
        limit:
          event.type === "open" ? -1 : event.viewport.width - event.size.width,
      };
    case "resize":
      return {
        input: -1,
        key: "all",
        limit: event.viewport.width - size.width,
      };
    case "raise":
    case "close":
    case "minimise":
      return { input: -1, key: event.key, limit: -1 };
  }
};

export type ModalTransition = typeof transitionModals;

interface Discovery {
  readonly edges: readonly ModalEdge[];
  readonly pending: readonly (readonly ModalState[])[];
  readonly snapshots: ReadonlyMap<string, ModalNode>;
}

interface ClosureState extends Discovery {
  readonly source: number;
}

interface EventState extends Discovery {
  readonly event: number;
}

const stepEvent = (
  state: Discovery,
  transition: ModalTransition,
  source: number,
  before: readonly ModalState[],
  event: number,
  input: ModalEvent,
): Discovery => {
  const after = transition(before, input);
  const observed = modalSnapshot(after);
  const identity = JSON.stringify(observed);
  const existing = state.snapshots.get(identity);
  if (existing !== undefined) {
    return {
      ...state,
      edges: [...state.edges, { event, source, target: existing.id }],
    };
  }
  if (state.pending.length >= 200) {
    throw new Error("Modal domain is not finite as declared");
  }
  const created: ModalNode = { ...observed, id: state.pending.length };
  return {
    edges: [...state.edges, { event, source, target: created.id }],
    pending: [...state.pending, after],
    snapshots: new Map([...state.snapshots, [identity, created]]),
  };
};

/** Breadth-first closure, not hand-picked safe edges. Every event runs at every
 * discovered state, including missing keys and duplicate lifecycle actions.
 * An injected production fault must survive projection into the observed facts. */
export const modalLifecycleFacts = (
  transition: ModalTransition = transitionModals,
) => {
  const empty = modalSnapshot([]);
  const initialSnapshots: ReadonlyMap<string, ModalNode> = new Map([
    [JSON.stringify(empty), { ...empty, id: 0 }],
  ]);
  const closed = iterateUntil<
    ClosureState,
    Pick<Discovery, "edges" | "snapshots">
  >(
    {
      edges: [],
      pending: [[]],
      snapshots: initialSnapshots,
      source: 0,
    },
    ({ edges, pending, snapshots, source }) => {
      const before = pending[source];
      if (before === undefined) {
        return { done: true, value: { edges, snapshots } };
      }
      const expanded = iterateUntil<EventState, Discovery>(
        {
          edges: [],
          event: 0,
          pending,
          snapshots,
        },
        ({ event, ...discovery }) => {
          const input = modalEvents[event];
          if (input === undefined) {
            return { done: true, value: discovery };
          }
          return {
            done: false,
            next: {
              ...stepEvent(discovery, transition, source, before, event, input),
              event: event + 1,
            },
          };
        },
      );
      return {
        done: false,
        next: {
          edges: [...edges, ...expanded.edges],
          pending: expanded.pending,
          snapshots: expanded.snapshots,
          source: source + 1,
        },
      };
    },
  );
  const events = modalEvents.map(
    (input, event): ModalInput => ({
      ...eventInputs(input),
      event,
      kind: input.type,
    }),
  );
  return {
    edges: [...closed.edges],
    events,
    snapshots: [...closed.snapshots.values()],
  };
};

const moduleFor = (facts: ModalFacts): string =>
  matrixModule(
    "ModalLifecycleData",
    { events: eventFields, snapshots: nodeFields },
    facts,
  );
export type ModalFacts = {
  readonly snapshots: readonly ModalNode[];
  readonly events: readonly ModalInput[];
  readonly edges: readonly ModalEdge[];
};

const modalDataWith = (transform: (facts: ModalFacts) => ModalFacts) =>
  modelDataFor(() => {
    const facts = transform(modalLifecycleFacts());
    return moduleFor(facts);
  });

/** A control names each window in bottom-first order, not encoded coordinates. */
const expandedWindow = (key: string, position: number): ModalState => ({
  expandedPoint: null,
  key,
  point: point(position),
});

/** Compare every named before-state field from the shared snapshot schema. */
const matchesSnapshot = (
  expected: ModalSnapshot,
  actual: ModalSnapshot,
): boolean =>
  SNAPSHOT_FIELDS.every((field) => actual[field] === expected[field]);

const corruptEdgeData = (
  event: Pick<ModalInput, "kind" | "key">,
  expected: ModalSnapshot,
  missingMessage: string,
  corrupt: (target: ModalSnapshot) => ModalSnapshot,
) =>
  modalDataWith((facts) => {
    const source = requireValue(
      facts.snapshots.find((row) => matchesSnapshot(expected, row)),
      missingMessage,
    );
    const input = requireValue(
      facts.events.find(
        (row) => row.kind === event.kind && row.key === event.key,
      ),
      missingMessage,
    );
    return {
      ...facts,
      edges: corruptOneFact(
        facts.edges,
        (row) => row.source === source.id && row.event === input.event,
        missingMessage,
        (edge) => {
          const target = requireValue(
            facts.snapshots.find((row) => row.id === edge.target),
            "Missing modal edge target",
          );
          const changed = corrupt(target);
          const replacement = requireValue(
            facts.snapshots.find((row) => matchesSnapshot(changed, row)),
            "Corrupted modal target is outside the declared node domain",
          );
          return { ...edge, target: replacement.id };
        },
      ),
    };
  });

export const modalLifecycleModelData = modalDataWith((facts) => facts);

/** Corrupt a domain record: initial safety must detect duplicate stack ranks. */
export const duplicateRankModalData = modalDataWith((facts) => {
  const expected = modalSnapshot([
    expandedWindow("a", 0),
    expandedWindow("b", 0),
  ]);
  return {
    ...facts,
    snapshots: corruptOneFact(
      facts.snapshots,
      (row) => matchesSnapshot(expected, row),
      "No two-window stack to corrupt",
      (row) => ({ ...row, bRank: 1 }),
    ),
  };
});

/** Corrupt one observed minimise: it forgets the expanded position. */
export const forgottenPositionModalData = corruptEdgeData(
  { key: "a", kind: "minimise" },
  modalSnapshot([expandedWindow("a", 2)]),
  "No expanded window to corrupt",
  (row) => ({ ...row, aSaved: 0 }),
);

/** Closing a leaves b then c, not c then b. The target remains a valid stack,
 * so only the independent order law can detect this focused step fault. */
export const reversedSurvivorsModalData = corruptEdgeData(
  { key: "a", kind: "close" },
  modalSnapshot([
    expandedWindow("a", 0),
    expandedWindow("b", 0),
    expandedWindow("c", 0),
  ]),
  "No three-window close to corrupt",
  (row) => ({ ...row, bRank: 2, cRank: 1 }),
);
