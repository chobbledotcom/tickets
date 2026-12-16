// effects: pure
import { sumOf } from "#fp";
import { firstDuplicateOrNull } from "#shared/seen-before.ts";
import { BUNNY_SUBREQUEST_LIMIT } from "#shared/subrequest-budget.ts";
import { safeIntegerAtLeast } from "#shared/validation/number.ts";

export const MAINTENANCE_MIN_INTERVAL_MS = 60_000;
const MAINTENANCE_REQUEST_CALL_RESERVE = 8;
export const MAINTENANCE_REQUEST_CALL_LIMIT =
  BUNNY_SUBREQUEST_LIMIT - MAINTENANCE_REQUEST_CALL_RESERVE;
export const MAINTENANCE_REQUEST_DATABASE_CALL_LIMIT = 40;
const MAINTENANCE_RESERVED_CALLS = 8;
export const MAINTENANCE_TASK_CALL_LIMIT =
  MAINTENANCE_REQUEST_CALL_LIMIT - MAINTENANCE_RESERVED_CALLS;
/** Claim, finish, and the final no-work claim remain outside the task
 * allowance. */
export const TASK_RUNNER_CALL_RESERVE = 3;
export const MAINTENANCE_REQUEST_DEADLINE_MS = 25_000;
export const MAINTENANCE_RELEASE_HEADROOM_MS = 1_000;

export type MaintenanceWakePolicy = "organic_safe" | "scheduled_only";

/** The runner for a due-queue task: take the task's queue, run one pass over
 * each row, and report whether the batch filled. A filled batch means work
 * likely remains. The caller then asks to be run again, instead of working
 * through the backlog inside one request's subrequest budget. */
export const dueBatchRunner =
  <Row>(
    due: () => Promise<readonly Row[]>,
    one: (row: Row) => Promise<void>,
    batchSize: number,
  ): (() => Promise<boolean>) =>
  async () => {
    const rows = await due();
    for (const row of rows) {
      await one(row);
    }
    return rows.length === batchSize;
  };

export type MaintenanceTaskContext = {
  checkpoint: string | null;
  completeTask: () => void;
  requestFollowUp: () => void;
  setCheckpoint: (checkpoint: string | null) => void;
};

export interface MaintenanceTaskCheck {
  /** Omitted when the task is always enabled and owns a permanent task row. */
  enabled?: () => boolean | Promise<boolean>;
  maxDatabaseCalls: number;
  maxExternalCalls: number;
  settingsKeys: readonly string[];
}

export const isMaintenanceCheckEnabled = (
  check: MaintenanceTaskCheck,
): boolean | Promise<boolean> => (check.enabled ? check.enabled() : true);

export interface MaintenanceTaskDeclaration {
  check: MaintenanceTaskCheck;
  deadlineMs: number;
  failureRetryIntervalMs: number;
  intervalMs: number;
  maxDatabaseCalls: number;
  maxExternalCalls: number;
  name: string;
  run: (context: MaintenanceTaskContext) => void | Promise<void>;
  wakePolicy: MaintenanceWakePolicy;
}

export const ORGANIC_WAKE = {
  externalAllowance: 0,
  wakePolicy: "organic_safe",
} as const;

export const tasksForWake = (
  tasks: readonly MaintenanceTaskDeclaration[],
  {
    externalAllowance,
    wakePolicy,
  }: {
    externalAllowance: number;
    wakePolicy: MaintenanceWakePolicy;
  },
): readonly MaintenanceTaskDeclaration[] =>
  wakePolicy === "scheduled_only"
    ? tasks
    : tasks.filter(
        (task) =>
          task.wakePolicy === wakePolicy &&
          task.check.maxExternalCalls + task.maxExternalCalls <=
            externalAllowance,
      );

export const maintenanceStartupCalls = (
  tasks: readonly MaintenanceTaskDeclaration[],
): { database: number; external: number; total: number } => {
  if (tasks.length === 0) return { database: 0, external: 0, total: 0 };
  const settingsRead = tasks.some((task) => task.check.settingsKeys.length > 0)
    ? 1
    : 0;
  // Task sync can issue one idempotent insert and one guarded delete.
  const database =
    2 +
    settingsRead +
    sumOf((task: MaintenanceTaskDeclaration) => task.check.maxDatabaseCalls)(
      tasks,
    );
  const external = sumOf(
    (task: MaintenanceTaskDeclaration) => task.check.maxExternalCalls,
  )(tasks);
  return { database, external, total: database + external };
};

const isNonNegativeInteger = safeIntegerAtLeast(0);

const assertNonNegativeInteger = (
  task: MaintenanceTaskDeclaration,
  value: number,
  label: string,
): void => {
  if (!isNonNegativeInteger(value)) {
    throw new Error(
      `${task.name} ${label} calls must be a non-negative integer`,
    );
  }
};

const validateTask = (task: MaintenanceTaskDeclaration): void => {
  if (!/^[a-z][a-z0-9_]*$/.test(task.name)) {
    throw new Error(`Invalid maintenance task name: ${task.name}`);
  }
  if (task.intervalMs < MAINTENANCE_MIN_INTERVAL_MS) {
    throw new Error(
      `${task.name} interval must be at least ${MAINTENANCE_MIN_INTERVAL_MS}ms`,
    );
  }
  if (
    task.failureRetryIntervalMs < MAINTENANCE_MIN_INTERVAL_MS ||
    task.failureRetryIntervalMs > task.intervalMs
  ) {
    throw new Error(
      `${task.name} failure retry must be between ${MAINTENANCE_MIN_INTERVAL_MS}ms and ${task.intervalMs}ms`,
    );
  }
  if (
    task.deadlineMs <= 0 ||
    task.deadlineMs > MAINTENANCE_REQUEST_DEADLINE_MS
  ) {
    throw new Error(
      `${task.name} deadline must be greater than 0ms and at most ${MAINTENANCE_REQUEST_DEADLINE_MS}ms`,
    );
  }
  assertNonNegativeInteger(task, task.maxDatabaseCalls, "database");
  assertNonNegativeInteger(task, task.maxExternalCalls, "external");
  assertNonNegativeInteger(
    task,
    task.check.maxDatabaseCalls,
    "enabled-check database",
  );
  assertNonNegativeInteger(
    task,
    task.check.maxExternalCalls,
    "enabled-check external",
  );
  const calls = task.maxDatabaseCalls + task.maxExternalCalls;
  if (calls > MAINTENANCE_TASK_CALL_LIMIT) {
    throw new Error(
      `${task.name} declares ${calls} calls; maximum is ${MAINTENANCE_TASK_CALL_LIMIT}`,
    );
  }
};

export const defineMaintenanceTasks = <
  const Tasks extends readonly MaintenanceTaskDeclaration[],
>(
  tasks: Tasks,
): Tasks => {
  const duplicate = firstDuplicateOrNull(tasks, (task) => task.name);
  if (duplicate !== null) {
    throw new Error(`Duplicate maintenance task: ${duplicate.item.name}`);
  }
  for (const task of tasks) validateTask(task);
  const startup = maintenanceStartupCalls(tasks);
  if (
    startup.database > MAINTENANCE_REQUEST_DATABASE_CALL_LIMIT ||
    startup.total > MAINTENANCE_REQUEST_CALL_LIMIT
  ) {
    throw new Error(
      `Maintenance checks declare ${startup.database} database and ${startup.total} total startup calls; maximums are ${MAINTENANCE_REQUEST_DATABASE_CALL_LIMIT} and ${MAINTENANCE_REQUEST_CALL_LIMIT}`,
    );
  }
  return tasks;
};

export const maintenanceTaskByName = (
  tasks: readonly MaintenanceTaskDeclaration[],
  name: string,
): MaintenanceTaskDeclaration => {
  const task = tasks.find((candidate) => candidate.name === name);
  if (!task) throw new Error(`Claimed undeclared maintenance task: ${name}`);
  return task;
};
