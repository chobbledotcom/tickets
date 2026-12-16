import { once } from "#fp";
import {
  type CleanupTask,
  failAfterCleanups,
  runCleanups,
} from "#scripts/cleanup.ts";
import { stateCell } from "#scripts/fp.ts";

export interface StartupCleanup {
  add: (cleanup: CleanupTask) => void;
  run: () => Promise<void>;
}

interface Stoppable {
  stop: CleanupTask;
}

export const startOnFirstUse = (
  start: () => Promise<Stoppable>,
  addCleanup: (cleanup: CleanupTask) => void,
): (() => Promise<void>) =>
  once(async () => {
    const resource = await start();
    addCleanup(resource.stop);
  });

export const startWithFailureCleanup = async <T>(
  start: (cleanup: StartupCleanup) => Promise<T>,
): Promise<T> => {
  const cleanups = stateCell<readonly CleanupTask[]>([]);
  const cleanup: StartupCleanup = {
    add: (task) => {
      cleanups.update((list) => [task, ...list]);
    },
    run: () => runCleanups(cleanups.get()),
  };
  try {
    return await start(cleanup);
  } catch (error) {
    return await failAfterCleanups(error, cleanups.get());
  }
};

const checkHealthy = async (
  request: () => Promise<Response>,
): Promise<boolean> => {
  try {
    const response = await request();
    const healthy = response.ok;
    await response.body?.cancel();
    return healthy;
  } catch {
    return false;
  }
};

export const waitForHealthy = async (
  request: () => Promise<Response>,
  wait: () => Promise<void>,
  beforeDeadline: () => boolean,
): Promise<boolean> => {
  while (beforeDeadline()) {
    if (await checkHealthy(request)) return true;
    await wait();
  }
  return false;
};
