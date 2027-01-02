import { settings } from "#db/settings.ts";
import { partition, unique } from "#fp";
import { collectItemsAsync, recordCell } from "#shared/fp/cells.ts";
import { withDeferredErrorReports } from "#shared/logger/index.ts";
import { tryResultAsync } from "#shared/result.ts";
import {
  getSubrequestRemaining,
  getSubrequestUsage,
  withSubrequestAllowance,
} from "#shared/subrequest-budget.ts";
import {
  claimNextMaintenanceTask,
  finishMaintenanceTask,
  type MaintenanceClaim,
  syncMaintenanceTaskRows,
} from "./claims.ts";
import {
  isMaintenanceCheckEnabled,
  MAINTENANCE_MIN_INTERVAL_MS,
  MAINTENANCE_RELEASE_HEADROOM_MS,
  MAINTENANCE_REQUEST_CALL_LIMIT,
  MAINTENANCE_REQUEST_DATABASE_CALL_LIMIT,
  MAINTENANCE_REQUEST_DEADLINE_MS,
  type MaintenanceTaskDeclaration,
  type MaintenanceWakePolicy,
  maintenanceStartupCalls,
  maintenanceTaskByName,
  ORGANIC_WAKE,
  TASK_RUNNER_CALL_RESERVE,
  tasksForWake,
} from "./definition.ts";

export type RunMaintenanceOptions = {
  combinedAllowance?: number;
  externalAllowance?: number;
  requestDeadline?: number;
  wakePolicy?: MaintenanceWakePolicy;
};

const taskCalls = (task: MaintenanceTaskDeclaration): number =>
  task.maxDatabaseCalls + task.maxExternalCalls;

const taskFits = (
  task: MaintenanceTaskDeclaration,
  remaining: { database: number; external: number; total: number },
): boolean =>
  task.maxDatabaseCalls <= remaining.database - TASK_RUNNER_CALL_RESERVE &&
  task.maxExternalCalls <= remaining.external &&
  taskCalls(task) <= remaining.total - TASK_RUNNER_CALL_RESERVE;

const enabledTasks = async (
  tasks: readonly MaintenanceTaskDeclaration[],
): Promise<{
  disabledNames: string[];
  enabled: MaintenanceTaskDeclaration[];
}> => {
  const states = await Promise.all(
    tasks.map(async (task) => ({
      enabled: await isMaintenanceCheckEnabled(task.check),
      task,
    })),
  );
  const [enabledStates, disabledStates] = partition(
    (state: { enabled: boolean; task: MaintenanceTaskDeclaration }) =>
      state.enabled,
  )(states);
  return {
    disabledNames: disabledStates.map(({ task }) => task.name),
    enabled: enabledStates.map(({ task }) => task),
  };
};

const runClaimedTask = async (
  task: MaintenanceTaskDeclaration,
  claim: MaintenanceClaim,
): Promise<unknown | null> => {
  const outcome = recordCell<{
    checkpoint: string | null;
    completed: boolean;
    failure: unknown | null;
    needsFollowUp: boolean;
  }>({
    checkpoint: claim.checkpoint,
    completed: false,
    failure: null,
    needsFollowUp: false,
  });
  try {
    // The allowance covers the calls that the task declares. An error report
    // is not one of them, so each report waits until the allowance ends.
    await withDeferredErrorReports(async () =>
      withSubrequestAllowance(
        {
          database: task.maxDatabaseCalls,
          external: task.maxExternalCalls,
          total: taskCalls(task),
        },
        () =>
          task.run({
            checkpoint: claim.checkpoint,
            completeTask: () => {
              outcome.patch({ completed: true });
            },
            requestFollowUp: () => {
              outcome.patch({ needsFollowUp: true });
            },
            setCheckpoint: (checkpoint) => {
              outcome.patch({ checkpoint });
            },
          }),
      ),
    );
    const { completed, needsFollowUp } = outcome.get();
    if (completed && needsFollowUp) {
      throw new Error(`${task.name} cannot complete and request a follow-up`);
    }
  } catch (error) {
    outcome.patch({ failure: error });
  }
  const { checkpoint, completed, failure, needsFollowUp } = outcome.get();
  await finishMaintenanceTask(claim, {
    checkpoint: failure === null ? checkpoint : claim.checkpoint,
    completed: failure === null && completed,
    intervalMs:
      failure === null
        ? needsFollowUp
          ? MAINTENANCE_MIN_INTERVAL_MS
          : task.intervalMs
        : task.failureRetryIntervalMs,
  });
  return failure;
};

type TaskFailure = { error: unknown; name: string };

const runTaskOrFailure = async (
  task: MaintenanceTaskDeclaration,
  claim: MaintenanceClaim,
): Promise<TaskFailure | null> => {
  const attempt = await tryResultAsync(() => runClaimedTask(task, claim));
  if (!attempt.ok) return { error: attempt.error, name: task.name };
  return attempt.value === null
    ? null
    : { error: attempt.value, name: task.name };
};

const runWithinAllowance = async (
  candidates: readonly MaintenanceTaskDeclaration[],
  requestDeadline: number,
): Promise<void> => {
  await settings.loadKeys(
    unique(candidates.flatMap((task) => task.check.settingsKeys)),
  );
  const { enabled, disabledNames } = await enabledTasks(candidates);
  try {
    await syncMaintenanceTaskRows(
      enabled.map((task) => task.name),
      disabledNames,
    );
  } catch (error) {
    throw new Error("Maintenance task list update failed", { cause: error });
  }
  const { items: failures } = await collectItemsAsync<TaskFailure, void>(
    async (emit) => {
      while (Date.now() < requestDeadline - MAINTENANCE_RELEASE_HEADROOM_MS) {
        const remaining = getSubrequestRemaining();
        const allowed = enabled.filter((task) => taskFits(task, remaining));
        if (allowed.length === 0) break;
        const claim = await claimNextMaintenanceTask(
          allowed.map((task) => task.name),
          requestDeadline - Date.now() + MAINTENANCE_RELEASE_HEADROOM_MS,
        );
        if (!claim) break;
        const failure = await runTaskOrFailure(
          maintenanceTaskByName(enabled, claim.name),
          claim,
        );
        if (failure !== null) emit(failure);
      }
    },
  );

  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((failure) => failure.error),
      `Maintenance failed: ${failures.map((failure) => failure.name).join(", ")}`,
    );
  }
};

const runMaintenance = (
  declarations: readonly MaintenanceTaskDeclaration[],
  options: RunMaintenanceOptions = {},
): Promise<void> => {
  const requestDeadline =
    options.requestDeadline ?? Date.now() + MAINTENANCE_REQUEST_DEADLINE_MS;
  const used = getSubrequestUsage();
  const combinedAllowance = Math.max(
    0,
    Math.min(
      options.combinedAllowance ?? MAINTENANCE_REQUEST_CALL_LIMIT,
      MAINTENANCE_REQUEST_CALL_LIMIT - used.total,
    ),
  );
  const databaseAllowance = Math.max(
    0,
    Math.min(
      combinedAllowance,
      MAINTENANCE_REQUEST_DATABASE_CALL_LIMIT - used.database,
    ),
  );
  const externalAllowance = Math.min(
    options.externalAllowance ?? combinedAllowance,
    combinedAllowance,
  );
  const candidates = tasksForWake(declarations, {
    externalAllowance,
    wakePolicy: options.wakePolicy ?? "scheduled_only",
  });
  const startup = maintenanceStartupCalls(candidates);
  if (
    startup.database > databaseAllowance ||
    startup.external > externalAllowance ||
    startup.total > combinedAllowance
  ) {
    return Promise.resolve();
  }
  return withSubrequestAllowance(
    {
      database: databaseAllowance,
      external: externalAllowance,
      total: combinedAllowance,
    },
    () => runWithinAllowance(candidates, requestDeadline),
  );
};

/** Run only database-safe work from an ordinary foreground request. */
const runOrganicMaintenance = (
  declarations: readonly MaintenanceTaskDeclaration[],
): Promise<void> => runMaintenance(declarations, ORGANIC_WAKE);

export const maintenance = {
  run: runMaintenance,
  runOrganic: runOrganicMaintenance,
};
