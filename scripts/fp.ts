/**
 * Functional and linear-time collection helpers shared across `scripts/`.
 *
 * Each helper encapsulates one recurring traversal or state pattern so script
 * modules avoid repeated `iterateUntil` / `lazyRef` plumbing and hidden
 * O(n^2) array spreads.
 */

import { iterateUntil, iterateUntilAsync, lazyRef } from "#fp";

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
  const [get, setValue] = lazyRef(() => initial);
  const write = (next: State): State => {
    setValue(next);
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
  return iterateUntil(0, (index) => {
    if (index >= nodes.length) return { done: true, value: nodes };
    enqueue(neighbors(nodes[index]!));
    return { done: false, next: index + 1 };
  });
};

/** Async breadth-first graph walk from `roots`, visiting each node once in O(V+E). */
export const walkGraphAsync = async <Node, Out>(
  roots: readonly Node[],
  visit: (node: Node) => Promise<{ item?: Out; next: readonly Node[] }>,
): Promise<Out[]> => {
  const { enqueue, nodes } = bfsQueue(roots);
  const { items } = await collectItemsAsync<Out, void>((emit) =>
    iterateUntilAsync(0, async (index) => {
      if (index >= nodes.length) return { done: true, value: undefined };
      const { item, next } = await visit(nodes[index]!);
      if (item !== undefined) emit(item);
      enqueue(next);
      return { done: false, next: index + 1 };
    }),
  );
  return items;
};
