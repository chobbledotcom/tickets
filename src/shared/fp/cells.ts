// effects: pure
/**
 * Small pure helpers for callback-lived state cells and linear-time unfolding.
 */

import { iterateUntil, iterateUntilAsync } from "#fp";

/** Immutable value cell backed by one encapsulated binding. */
export interface StateCell<State> {
  get: () => State;
  update: (fn: (current: State) => State) => State;
  write: (next: State) => State;
}

/** Partial record patch, either as fields or derived from current state. */
type RecordPatch<State extends object> =
  | Partial<State>
  | ((current: State) => Partial<State>);

/** Immutable record cell that merges partial field updates. */
export interface RecordCell<State extends object> extends StateCell<State> {
  patch: (fields: RecordPatch<State>) => State;
}

/** Hold one value across callbacks without a mutable binding at call sites. */
export const stateCell = <State>(initial: State): StateCell<State> => {
  // single-assignment-ignore: holds cell value across callbacks
  let value = initial;
  const get = (): State => value;
  const write = (next: State): State => {
    value = next;
    return next;
  };
  return {
    get,
    update: (fn) => write(fn(value)),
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
    patch: (fields) =>
      cell.update((current) => ({
        ...current,
        ...(typeof fields === "function" ? fields(current) : fields),
      })),
  };
};

type Emit<Item> = (item: Item) => void;
type UnfoldStep<State, Item> = (
  state: State,
) => { next: State; value: Item } | null;
type AccumStep<State, Item, Out> = (
  state: State,
  item: Item,
) => readonly [State, Out];

const makeCollector = <Item>(): {
  emit: Emit<Item>;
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

/** Run `produce` with a scoped `emit` callback and return items and result. */
export const collectItemsWith = <Item, Result>(
  produce: (emit: Emit<Item>) => Result,
): { items: Item[]; result: Result } => {
  const { emit, items } = makeCollector<Item>();
  return { items, result: produce(emit) };
};

/** Run `produce` with a scoped `emit` callback and return collected items in O(n). */
export const collectItems = <Item>(
  produce: (emit: Emit<Item>) => void,
): Item[] => collectItemsWith(produce).items;

/** Run async `produce` with a scoped `emit` callback and return items and result. */
export const collectItemsAsync = async <Item, Result>(
  produce: (emit: Emit<Item>) => Promise<Result>,
): Promise<{ items: Item[]; result: Result }> => {
  const { emit, items } = makeCollector<Item>();
  const result = await produce(emit);
  return { items, result };
};

/** Advance `state` asynchronously while `step` returns a next value. */
export const followAsync = <State>(
  initial: State,
  step: (state: State) => Promise<State | undefined>,
): Promise<State> =>
  iterateUntilAsync(initial, async (current) => {
    const next = await step(current);
    return next === undefined
      ? { done: true, value: current }
      : { done: false, next };
  });

/** Step from `initial` until `step` returns null, returning values and final state. */
export const unfoldWithState =
  <State, Item>(step: UnfoldStep<State, Item>) =>
  (initial: State): { items: Item[]; state: State } => {
    const { items, result: state } = collectItemsWith<Item, State>((emit) =>
      iterateUntil<State, State>(initial, (current) => {
        const result = step(current);
        if (result === null) return { done: true, value: current };
        emit(result.value);
        return { done: false, next: result.next };
      }),
    );
    return { items, state };
  };

/** Step from `initial` until `step` returns null, collecting values in O(n). */
export const unfold = <State, Item>(
  initial: State,
  step: UnfoldStep<State, Item>,
): Item[] => unfoldWithState(step)(initial).items;

/** Thread `state` across `items` in order, returning outputs and final state. */
export const mapAccum =
  <State, Item, Out>(step: AccumStep<State, Item, Out>) =>
  (items: readonly Item[], initial: State): { items: Out[]; state: State } => {
    const state = stateCell(initial);
    const mapped = items.map((item) => {
      const [nextState, value] = step(state.get(), item);
      state.write(nextState);
      return value;
    });
    return { items: mapped, state: state.get() };
  };

/** Thread `state` across `items` in order, collecting one output per item in O(n). */
export const mapWithState = <State, Item, Out>(
  items: readonly Item[],
  initial: State,
  step: AccumStep<State, Item, Out>,
): Out[] => mapAccum(step)(items, initial).items;
