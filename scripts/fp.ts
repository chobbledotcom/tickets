/**
 * Functional and linear-time collection helpers shared across `scripts/`.
 *
 * Each helper encapsulates one recurring traversal or state pattern so script
 * modules avoid repeated `iterateUntil` / `lazyRef` plumbing and hidden
 * O(n^2) array spreads.
 */

import { iterateUntil, lazyRef } from "#fp";
import { mapConcurrent } from "#shared/concurrency.ts";

/** Immutable value cell backed by `lazyRef`. */
export interface StateCell<State> {
  get: () => State;
  update: (fn: (current: State) => State) => State;
  write: (next: State) => State;
}

/** Immutable record cell that merges partial field updates. */
export interface RecordCell<State extends object> extends StateCell<State> {
  patch: (fields: Partial<State>) => State;
}

/** Hold one value across callbacks without a mutable binding. */
export const stateCell = <State>(initial: State): StateCell<State> => {
  const [getBox, setBox] = lazyRef(() => ({ value: initial }));
  const get = (): State => getBox().value;
  const write = (next: State): State => {
    setBox({ value: next });
    return next;
  };
  return {
    get,
    update: (fn) => write(fn(get())),
    write,
  };
};

/** Hold one record across callbacks with immutable partial updates. */
export const recordCell = <State extends object>(
  initial: State,
): RecordCell<State> => {
  const cell = stateCell(initial);
  return {
    ...cell,
    patch: (fields) => cell.update((current) => ({ ...current, ...fields })),
  };
};

const makeCollector = <Item>(): {
  emit: (item: Item) => void;
  items: Item[];
} => {
  const items: Item[] = [];
  return {
    emit: (item) => {
      // single-assignment-ignore: accumulates emitted items in O(n)
      items.push(item);
    },
    items,
  };
};

/** Run `produce` with a scoped `emit` callback and return collected items in O(n). */
export const collectItems = <Item>(
  produce: (emit: (item: Item) => void) => void,
): Item[] => {
  const { emit, items } = makeCollector<Item>();
  produce(emit);
  return items;
};

/** Run async `produce` with a scoped `emit` callback and return items and result. */
export const collectItemsAsync = async <Item, Result>(
  produce: (emit: (item: Item) => void) => Promise<Result>,
): Promise<{ items: Item[]; result: Result }> => {
  const { emit, items } = makeCollector<Item>();
  const result = await produce(emit);
  return { items, result };
};

/** Advance `state` while `step` returns a next value; return the final state. */
export const follow = <State>(
  initial: State,
  step: (state: State) => State | undefined,
): State =>
  iterateUntil(initial, (current) => {
    const next = step(current);
    return next === undefined
      ? { done: true, value: current }
      : { done: false, next };
  });

/** Step from `initial` until `step` returns null, collecting values in O(n). */
export const unfold = <State, Item>(
  initial: State,
  step: (state: State) => { next: State; value: Item } | null,
): Item[] =>
  collectItems((emit) => {
    iterateUntil<State, void>(initial, (state) => {
      const result = step(state);
      if (result === null) return { done: true, value: undefined };
      emit(result.value);
      return { done: false, next: result.next };
    });
  });

/** Thread `state` across `items` in order, collecting one output per item in O(n). */
export const mapWithState = <State, Item, Out>(
  items: readonly Item[],
  initial: State,
  step: (state: State, item: Item) => readonly [State, Out],
): Out[] => {
  const state = stateCell(initial);
  return items.map((item) => {
    const [nextState, value] = step(state.get(), item);
    state.write(nextState);
    return value;
  });
};

const bfsQueue = <Node>(roots: readonly Node[]) => {
  const seen = new Set<Node>();
  const nodes: Node[] = [];
  const enqueue = (items: readonly Node[]): void => {
    for (const node of items) {
      if (seen.has(node)) continue;
      // single-assignment-ignore: tracks visited graph nodes in O(1)
      seen.add(node);
      // single-assignment-ignore: appends frontier node to BFS queue in O(1)
      nodes.push(node);
    }
  };
  enqueue(roots);
  return { enqueue, nodes };
};

/** Breadth-first reachability walk from `roots`, visiting each node once in O(V+E). */
export const walkReachable = <Node>(
  roots: readonly Node[],
  neighbors: (node: Node) => readonly Node[],
): Node[] => {
  const { enqueue, nodes } = bfsQueue(roots);
  for (const node of nodes) enqueue(neighbors(node));
  return nodes;
};

/** Async breadth-first graph walk from `roots`, visiting each node once in O(V+E). */
export const walkGraphAsync = async <Node, Out>(
  roots: readonly Node[],
  visit: (node: Node) => Promise<{ item?: Out; next: readonly Node[] }>,
): Promise<Out[]> => {
  const { enqueue, nodes } = bfsQueue(roots);
  const { items } = await collectItemsAsync<Out, void>(async (emit) => {
    for (const node of nodes) {
      const { item, next } = await visit(node);
      if (item !== undefined) emit(item);
      enqueue(next);
    }
  });
  return items;
};

/** Breadth-first discovery of states keyed by `keyOf`, assigning sequential ids
 * and collecting every emitted transition in O(V+E). */
export const discoverGraph = <State, Key, Edge>(
  initial: State,
  keyOf: (state: State) => Key,
  expand: (
    state: State,
    sourceId: number,
    resolve: (next: State) => number,
  ) => readonly Edge[],
): { edges: Edge[]; states: State[] } => {
  const ids = new Map<Key, number>([[keyOf(initial), 0]]);
  const states: State[] = [initial];
  const resolve = (next: State): number => {
    const key = keyOf(next);
    const existing = ids.get(key);
    if (existing !== undefined) return existing;
    const id = states.length;
    // single-assignment-ignore: records discovered state id in O(1)
    ids.set(key, id);
    // single-assignment-ignore: appends discovered state to BFS queue in O(1)
    states.push(next);
    return id;
  };
  const edges = collectItems<Edge>((emit) => {
    for (const [sourceId, state] of states.entries()) {
      for (const edge of expand(state, sourceId, resolve)) emit(edge);
    }
  });
  return { edges, states };
};

/** Track keys in O(1), returning true on first visit and false on repeats. */
export const claimUnique = <Key>(): ((key: Key) => boolean) => {
  const seen = new Set<Key>();
  return (key) => {
    if (seen.has(key)) return false;
    // single-assignment-ignore: records claimed key in O(1)
    seen.add(key);
    return true;
  };
};

/** First key repeated by `keyOf`, or undefined when every item has a unique key. */
export const firstDuplicateBy =
  <Item, Key>(keyOf: (item: Item) => Key) =>
  (items: readonly Item[]): Key | undefined => {
    const claim = claimUnique<Key>();
    for (const item of items) {
      const key = keyOf(item);
      if (!claim(key)) return key;
    }
    return;
  };

/** Index items by `keyOf`, calling `onDuplicate` when any key appears more than once. */
export const uniqueMapBy = <Item, Key>(
  items: readonly Item[],
  keyOf: (item: Item) => Key,
  onDuplicate: (key: Key, group: readonly Item[]) => never,
): Map<Key, Item> => {
  const index = new Map<Key, Item>();
  for (const item of items) {
    const key = keyOf(item);
    if (index.has(key)) onDuplicate(key, [index.get(key)!, item]);
    // single-assignment-ignore: indexes unique item by key in O(1)
    index.set(key, item);
  }
  return index;
};

/** True when `key` is an own property of `record` (never matching `Object.prototype`). */
export const hasOwnKey = (
  record: Readonly<Record<string, unknown>> | undefined,
  key: string,
): boolean => record !== undefined && Object.hasOwn(record, key);

/** Read own property `key` from `record`, or undefined when absent or inherited. */
export const ownValue = <Value>(
  record: Readonly<Record<string, Value>> | undefined,
  key: string,
): Value | undefined => (hasOwnKey(record, key) ? record![key] : undefined);

/** Concurrency limits that prevent FD (`EMFILE`) and subprocess/HTTP storms. */
const FILE_IO_CONCURRENCY = 32;
const SUBPROCESS_IO_CONCURRENCY = 8;

/** Map an async file-I/O task over `items` with bounded FD concurrency (32). */
export const mapFileIo = <Item, Out>(
  fn: (item: Item) => Promise<Out>,
): ((items: readonly Item[]) => Promise<Out[]>) =>
  mapConcurrent(FILE_IO_CONCURRENCY, fn);

/** Map an async subprocess or network task over `items` with bounded concurrency (8). */
export const mapSubprocessIo = <Item, Out>(
  fn: (item: Item) => Promise<Out>,
): ((items: readonly Item[]) => Promise<Out[]>) =>
  mapConcurrent(SUBPROCESS_IO_CONCURRENCY, fn);
