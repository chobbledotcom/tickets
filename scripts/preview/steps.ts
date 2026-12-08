// effects: pure
/** Run steps one after another. */

import { errorMessage } from "#shared/error-message.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

/** Turn a rejected result promise into an error result. */
export const catchResult = <Value>(
  promise: Promise<Result<Value>>,
): Promise<Result<Value>> =>
  promise.catch((error: unknown) => errorResult(errorMessage(error)));

/** How long to wait for a site step to answer. */
export type Pace = {
  attempts: number;
  delayMs: number;
  sleep: (ms: number) => Promise<void>;
};

/** Turn the value of a result. An error passes on as it is. */
export const mapped = <Answer, Value>(
  result: Result<Answer>,
  map: (answer: Answer) => Value,
): Result<Value> => (result.ok ? okResult(map(result.value)) : result);

/** Run the next step on a value that an earlier step found. An error stops
 * the chain and passes on as it is. */
export const andThen = async <From, To>(
  result: Promise<Result<From>>,
  next: (value: From) => Promise<Result<To>>,
): Promise<Result<To>> => {
  const done = await result;
  return done.ok ? next(done.value) : done;
};

/** Read a value until `done` accepts it, or the attempts run out. The answer
 * is the last value read, whether or not `done` accepted it. */
export const poll = async <Value>(
  pace: Pace,
  read: () => Promise<Value>,
  done: (value: Value) => boolean,
  attempt = 1,
  delayFor: (delayMs: number, attempt: number) => number = (delayMs) => delayMs,
): Promise<Value> => {
  const value = await read();
  if (done(value) || attempt >= pace.attempts) return value;
  await pace.sleep(delayFor(pace.delayMs, attempt));
  return poll(pace, read, done, attempt + 1, delayFor);
};

/** Run a step for each item, in order, and stop at the first failure. The
 * answer holds what each step reported. */
export const eachInOrder = async <Item, Report>(
  items: readonly Item[],
  step: (item: Item) => Promise<Result<Report>>,
  index = 0,
): Promise<Result<Report[]>> => {
  if (index >= items.length) return okResult([]);
  const done = await step(items[index]!);
  if (!done.ok) return done;
  return mapped(await eachInOrder(items, step, index + 1), (rest) => [
    done.value,
    ...rest,
  ]);
};

/** Run an async step for each item, in order, and collect the answers. */
export const mapInOrder = async <Item, Value>(
  items: readonly Item[],
  step: (item: Item) => Promise<Value>,
  index = 0,
): Promise<Value[]> => {
  if (index >= items.length) return [];
  const value = await step(items[index]!);
  return [value, ...(await mapInOrder(items, step, index + 1))];
};

/** Run `step` and prefix any thrown error with `name`. */
export const namedStep = async <Value>(
  name: string,
  step: () => Promise<Value>,
): Promise<Value> => {
  try {
    return await step();
  } catch (error) {
    throw new Error(`${name}: ${errorMessage(error)}`);
  }
};

/** Fold an async step over `items` in order, starting from `initial`. */
export const foldInOrder = <Item, State>(
  items: readonly Item[],
  initial: State,
  step: (state: State, item: Item) => Promise<State>,
): Promise<State> =>
  items.reduce<Promise<State>>(
    async (pending, item) => step(await pending, item),
    Promise.resolve(initial),
  );

/** Run each step in order, and stop at the first failure. The answer joins
 * the lines that the steps reported. */
export const inSequence = async (
  steps: readonly (() => Promise<Result<string[]>>)[],
): Promise<Result<string[]>> =>
  mapped(await eachInOrder(steps, (step) => step()), (reports) =>
    reports.flat(),
  );
