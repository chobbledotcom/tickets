import { mapSequential } from "#fp";
import { rethrowUnlessNotFound } from "./not-found.ts";
import { removeTree } from "./process.ts";

export type CleanupTask = () => void | Promise<void>;

export const throwCollectedErrors = (errors: unknown[]): void => {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "Multiple errors occurred");
  }
};

/** Wait for every promise to settle, then raise every rejection collected. */
export const waitForAll = async <T>(work: Promise<T>[]): Promise<T[]> => {
  const settled = await Promise.allSettled(work);
  const errors = settled.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  const values = settled.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  throwCollectedErrors(errors);
  return values;
};

const collectCleanupErrors = async (
  cleanups: readonly CleanupTask[],
): Promise<unknown[]> =>
  (
    await mapSequential(async (cleanup: CleanupTask): Promise<unknown[]> => {
      try {
        await cleanup();
        return [];
      } catch (error) {
        return [error];
      }
    })(cleanups)
  ).flat();

/** Run every cleanup in order, then surface every failure. */
export const runCleanups = async (
  cleanups: readonly CleanupTask[],
): Promise<void> => {
  const errors = await collectCleanupErrors(cleanups);
  throwCollectedErrors(errors);
};

/** Remove a generated file while accepting that another cleanup removed it. */
export const removeIfPresent = async (
  path: string,
  remove: (path: string) => Promise<void> = (path) => Deno.remove(path),
): Promise<void> => {
  await remove(path).catch(rethrowUnlessNotFound);
};

/** Remove a directory tree while accepting that it is already absent. */
export const removeTreeIfPresent = (path: string): Promise<void> =>
  removeIfPresent(path, removeTree);

type Settled<T> = { value: T } | { error: unknown };

const settlePromise = <T>(promise: Promise<T>): Promise<Settled<T>> =>
  promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

const startTask = <T>(task: () => Promise<T>): Promise<T> => {
  try {
    return Promise.resolve(task());
  } catch (error) {
    return Promise.reject(error);
  }
};

/** Run a task and all cleanup work without letting either hide another error. */
export const withCleanup = async <T>(
  task: () => Promise<T>,
  cleanups: readonly CleanupTask[],
): Promise<T> => {
  const outcome = await settlePromise(startTask(task));

  const cleanupErrors = await collectCleanupErrors(cleanups);
  if ("error" in outcome) {
    if (cleanupErrors.length === 0) throw outcome.error;
    throw new AggregateError(
      [outcome.error, ...cleanupErrors],
      "Multiple errors occurred",
    );
  }

  throwCollectedErrors(cleanupErrors);
  return outcome.value;
};

/**
 * Clean up something that is still being started.
 *
 * Starting a slow resource early so its wait overlaps other setup means the
 * setup after it can fail while the resource is still on its way. Checking a
 * "did it finish" variable at clean-up time would miss it and leak whatever
 * arrived afterwards, so the returned task waits for the start to settle and
 * releases whatever it produced.
 *
 * A start that failed has nothing to release, and raises its own error rather
 * than dropping it: the work may well have failed first and never reached the
 * point of awaiting the start, and a failure nobody ever sees is worse than one
 * reported twice.
 */
export const releaseWhenStarted = <T>(
  starting: Promise<T>,
  release: (started: T) => void | Promise<void>,
): CleanupTask => {
  // Claim the outcome now: without this, a start that fails while the caller is
  // still busy elsewhere is reported as an unhandled rejection.
  const settled = settlePromise(starting);
  return async () => {
    const outcome = await settled;
    if ("error" in outcome) throw outcome.error;
    await release(outcome.value);
  };
};

export const failAfterCleanups = (
  error: unknown,
  cleanups: readonly CleanupTask[],
): Promise<never> => withCleanup<never>(() => Promise.reject(error), cleanups);

export type TempDirBody<Result> = (dir: string) => Promise<Result>;

/** Create a temporary directory, run `body`, and remove the tree afterwards
 * without masking any error from `body`. */
export const withTempDirectory = async <Result>(
  options: Deno.MakeTempOptions,
  body: TempDirBody<Result>,
): Promise<Result> => {
  const dir = await Deno.makeTempDir(options);
  return await withCleanup(() => body(dir), [() => removeTreeIfPresent(dir)]);
};
