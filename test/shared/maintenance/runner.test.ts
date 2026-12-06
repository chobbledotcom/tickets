import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { execute, queryOne } from "#db/client.ts";
import { sql, sqlList } from "#db/sql.ts";
import {
  defineMaintenanceTasks,
  MAINTENANCE_MIN_INTERVAL_MS,
  MAINTENANCE_TASK_CALL_LIMIT,
  type MaintenanceTaskDeclaration,
} from "#shared/maintenance/definition.ts";
import { maintenance } from "#shared/maintenance/runner.ts";
import {
  countSubrequest,
  getSubrequestUsage,
  runWithSubrequestBudget,
} from "#shared/subrequest-budget.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { maintenanceDeclaration as declaration } from "./fixtures.ts";

const forceDue = (names: string[]): Promise<unknown> =>
  execute(
    sql`UPDATE maintenance_tasks SET next_run_at = 0
      WHERE name IN (${sqlList(names)})`,
  );

const nextRunAt = async (name: string): Promise<number> => {
  const row = await queryOne<{ next_run_at: number }>(
    sql`SELECT next_run_at FROM maintenance_tasks WHERE name = ${name}`,
  );
  if (!row) throw new Error(`Maintenance task not found: ${name}`);
  return row.next_run_at;
};

const taskTiming = (name: string) =>
  queryOne<{ last_finished_at: number; next_run_at: number }>(
    sql`SELECT last_finished_at, next_run_at
       FROM maintenance_tasks WHERE name = ${name}`,
  );

const runBudgeted = (
  tasks: ReturnType<typeof defineMaintenanceTasks>,
  options?: Parameters<typeof maintenance.run>[1],
) => runWithSubrequestBudget(() => maintenance.run(tasks, options));

const runSingleTask = (
  name: string,
  run: Parameters<typeof declaration>[1],
  declOpts?: Parameters<typeof declaration>[2],
  runOpts?: Parameters<typeof maintenance.run>[1],
) =>
  runBudgeted(
    defineMaintenanceTasks([declaration(name, run, declOpts)]),
    runOpts,
  );

const expectRan = async (
  name: string,
  expectedCount: number,
  declOpts?: Parameters<typeof declaration>[2],
  runOpts?: Parameters<typeof maintenance.run>[1],
  organic = false,
): Promise<void> => {
  const fn = spy(() => {});
  const tasks = defineMaintenanceTasks([declaration(name, fn, declOpts)]);
  await runWithSubrequestBudget(() =>
    organic ? maintenance.runOrganic(tasks) : maintenance.run(tasks, runOpts),
  );
  expect(fn.calls.length).toBe(expectedCount);
};

describeWithEnv("maintenance runner", { db: true }, () => {
  test("names a failure while updating the task list", async () => {
    await execute(sql`DROP TABLE maintenance_tasks`);
    await expect(runSingleTask("unreachable", () => {})).rejects.toThrow(
      "Maintenance task list update failed",
    );
  });

  test("isolates a failed task and reports it after another task runs", async () => {
    const ran: string[] = [];
    const tasks = defineMaintenanceTasks([
      declaration(
        "fails",
        () => {
          ran.push("fails");
          throw new Error("broken task");
        },
        { intervalMs: 120_000 },
      ),
      declaration(
        "works",
        () => {
          ran.push("works");
        },
        { intervalMs: 120_000 },
      ),
    ]);

    await expect(runBudgeted(tasks)).rejects.toThrow(
      "Maintenance failed: fails",
    );
    expect(ran.sort()).toEqual(["fails", "works"]);
    expect(
      (await nextRunAt("works")) - (await nextRunAt("fails")),
    ).toBeGreaterThan(50_000);
  });

  test("reports every failed task by name", async () => {
    const fail = (name: string): MaintenanceTaskDeclaration =>
      declaration(name, () => {
        throw new Error(name);
      });
    await expect(
      runBudgeted(defineMaintenanceTasks([fail("first"), fail("second")])),
    ).rejects.toThrow("Maintenance failed: first, second");
  });

  test("reports a lost release without hiding the completed task", async () => {
    await expect(
      runSingleTask(
        "release_fails",
        async () => {
          await execute(sql`CREATE TRIGGER fail_maintenance_release
            BEFORE UPDATE ON maintenance_tasks
            WHEN OLD.name = 'release_fails' AND NEW.lease_token IS NULL
            BEGIN SELECT RAISE(ABORT, 'release failed'); END`);
        },
        { maxDatabaseCalls: 1 },
      ),
    ).rejects.toThrow("Maintenance failed: release_fails");
  });

  test("an immediate second run does not catch up missed intervals", async () => {
    const fn = spy(() => {});
    const tasks = defineMaintenanceTasks([declaration("cadence", fn)]);
    await runBudgeted(tasks);
    await runBudgeted(tasks);
    expect(fn.calls.length).toBe(1);
  });

  test("a successful task can request an early follow-up", async () => {
    await runSingleTask(
      "follow_up",
      ({ requestFollowUp }) => requestFollowUp(),
      { intervalMs: 300_000 },
    );
    const timing = await taskTiming("follow_up");
    expect(timing?.next_run_at).toBe(
      (timing?.last_finished_at ?? 0) + MAINTENANCE_MIN_INTERVAL_MS,
    );
  });

  test("passes and saves a successful task checkpoint", async () => {
    await execute(
      sql`INSERT INTO maintenance_tasks (name, checkpoint, next_run_at)
       VALUES ('checkpoint_task', 'page-1', 0)`,
    );
    await runSingleTask("checkpoint_task", ({ checkpoint, setCheckpoint }) => {
      expect(checkpoint).toBe("page-1");
      setCheckpoint("page-2");
    });
    expect(
      await queryOne<{ checkpoint: string }>(
        sql`SELECT checkpoint FROM maintenance_tasks WHERE name = 'checkpoint_task'`,
      ),
    ).toEqual({ checkpoint: "page-2" });
  });

  test("a completed task cannot be claimed again", async () => {
    const fn = spy(({ completeTask }: { completeTask: () => void }) =>
      completeTask(),
    );
    const tasks = defineMaintenanceTasks([declaration("one_time", fn)]);
    await runBudgeted(tasks);
    await forceDue(["one_time"]);
    await runBudgeted(tasks);
    expect(fn.calls.length).toBe(1);
  });

  test("a task cannot complete and request a follow-up", async () => {
    await expect(
      runSingleTask(
        "conflicting_result",
        ({ completeTask, requestFollowUp }) => {
          completeTask();
          requestFollowUp();
        },
      ),
    ).rejects.toThrow("Maintenance failed: conflicting_result");
    expect(
      await queryOne<{ completed_at: number | null }>(
        sql`SELECT completed_at FROM maintenance_tasks WHERE name = 'conflicting_result'`,
      ),
    ).toEqual({ completed_at: null });
  });

  test("scheduled-only work is excluded from organic runs", async () => {
    await expectRan(
      "scheduled_only",
      0,
      { wakePolicy: "scheduled_only" },
      undefined,
      true,
    );
  });

  test("a disabled task is removed without running", async () => {
    await execute(
      sql`INSERT INTO maintenance_tasks (name, next_run_at) VALUES ('disabled', 0)`,
    );
    await runSingleTask(
      "disabled",
      () => {
        throw new Error("disabled task ran");
      },
      { check: { enabled: () => false } },
    );
    expect(
      await queryOne(
        sql`SELECT name FROM maintenance_tasks WHERE name = 'disabled'`,
      ),
    ).toBeNull();
  });

  test("the default scheduled wake includes scheduled-only work", async () => {
    await expectRan("scheduled_default", 1, { wakePolicy: "scheduled_only" });
  });

  test("a task that cannot fit keeps its due time", async () => {
    const tasks = defineMaintenanceTasks([
      declaration("too_large", () => {}, { maxDatabaseCalls: 1 }),
    ]);
    await runBudgeted(tasks);
    await forceDue(["too_large"]);
    const before = await nextRunAt("too_large");
    await runBudgeted(tasks, { combinedAllowance: 4 });
    expect(await nextRunAt("too_large")).toBe(before);
  });

  test("passes a cooperative deadline and exact task allowances", async () => {
    const seen: {
      database: number;
      deadline: number;
      external: number;
      total: number;
    }[] = [];
    const before = Date.now();
    await runSingleTask(
      "budgeted",
      ({ budget, deadline }) => {
        const remaining = budget.remaining();
        seen.push({
          database: remaining.database,
          deadline,
          external: remaining.external,
          total: remaining.total,
        });
      },
      { deadlineMs: 5_000, maxDatabaseCalls: 3, maxExternalCalls: 2 },
    );
    expect(seen).toEqual([
      { database: 3, deadline: seen[0]!.deadline, external: 2, total: 5 },
    ]);
    expect(seen[0]!.deadline).toBeGreaterThanOrEqual(before + 4_000);
    expect(seen[0]!.deadline).toBeLessThanOrEqual(before + 5_100);
  });

  test("keeps the lease past the request deadline", async () => {
    let leaseExpiresAt = 0;
    const requestDeadline = Date.now() + 5_000;
    await runSingleTask(
      "lease_lifetime",
      async () => {
        const row = await queryOne<{ lease_expires_at: number }>(
          sql`SELECT lease_expires_at FROM maintenance_tasks WHERE name = 'lease_lifetime'`,
        );
        if (!row) throw new Error("Maintenance lease not found");
        leaseExpiresAt = row.lease_expires_at;
      },
      { maxDatabaseCalls: 1 },
      { requestDeadline },
    );
    expect(leaseExpiresAt - requestDeadline).toBeGreaterThan(500);
    expect(leaseExpiresAt - requestDeadline).toBeLessThan(1_500);
  });

  test("the default request deadline preserves release headroom", async () => {
    let deadline = 0;
    const before = Date.now();
    await runSingleTask(
      "release_headroom",
      (context) => {
        deadline = context.deadline;
      },
      { deadlineMs: 25_000 },
    );
    expect(deadline).toBeGreaterThan(before + 23_000);
    expect(deadline).toBeLessThan(before + 24_500);
  });

  test("an expired request deadline starts no task", async () => {
    await expectRan("expired_request", 0, undefined, { requestDeadline: 0 });
  });

  test("zero combined allowance skips scheduler bookkeeping", async () => {
    const fn = spy(() => {});
    const tasks = defineMaintenanceTasks([declaration("no_allowance", fn)]);
    await runWithSubrequestBudget(async () => {
      await maintenance.run(tasks, { combinedAllowance: 0 });
      expect(getSubrequestUsage()).toEqual({
        database: 0,
        external: 0,
        total: 0,
      });
    });
    expect(fn.calls.length).toBe(0);
  });

  test("an allowance below startup cost skips all bookkeeping", async () => {
    const tasks = defineMaintenanceTasks([
      declaration("startup_cost", () => {}, {
        check: {
          enabled: async () => {
            await queryOne(sql`SELECT 1`);
            return true;
          },
          maxDatabaseCalls: 1,
        },
      }),
    ]);
    await runWithSubrequestBudget(async () => {
      await maintenance.run(tasks, { combinedAllowance: 1 });
      expect(getSubrequestUsage()).toEqual({
        database: 0,
        external: 0,
        total: 0,
      });
    });
  });

  test("an external activation check needs external startup allowance", async () => {
    const checkFn = spy(() => true);
    await runSingleTask(
      "external_startup",
      () => {},
      { check: { enabled: checkFn, maxExternalCalls: 1 } },
      { externalAllowance: 0 },
    );
    expect(checkFn.calls.length).toBe(0);
  });

  for (const [label, kind, priorCount, maxDatabaseCalls, expected] of [
    [
      "subtracts request calls already used from the maintenance envelope",
      "database",
      2,
      30,
      1,
    ],
    [
      "prior external calls leave the separate database allowance available",
      "external",
      3,
      MAINTENANCE_TASK_CALL_LIMIT,
      1,
    ],
    [
      "prior database calls preserve the database request ceiling",
      "database",
      3,
      MAINTENANCE_TASK_CALL_LIMIT,
      0,
    ],
  ] as const) {
    test(label, async () => {
      const fn = spy(() => {});
      const tasks = defineMaintenanceTasks([
        declaration(`headroom_${kind}_${maxDatabaseCalls}`, fn, {
          maxDatabaseCalls,
        }),
      ]);
      await runWithSubrequestBudget(async () => {
        for (let i = 0; i < priorCount; i++) {
          countSubrequest(kind, `earlier call ${i + 1}`);
        }
        await maintenance.run(tasks);
      });
      expect(fn.calls.length).toBe(expected);
    });
  }

  test("zero external allowance leaves external tasks due", async () => {
    await expectRan("external", 0, { maxExternalCalls: 1 }, undefined, true);
  });

  test("organic and authenticated wakes race through one durable claim", async () => {
    const fn = spy(() => {});
    const tasks = defineMaintenanceTasks([declaration("wake_race", fn)]);
    await Promise.all([
      runBudgeted(tasks, { wakePolicy: "organic_safe" }),
      runBudgeted(tasks),
    ]);
    expect(fn.calls.length).toBe(1);
  });

  for (const [minutes, expectedBatches] of [
    [1, 15],
    [5, 3],
    [15, 1],
  ] as const) {
    test(`${minutes}-minute pings drain ${expectedBatches} bounded batch(es) in fifteen minutes`, async () => {
      const name = `cadence_${minutes}`;
      const fn = spy(() => {});
      const tasks = defineMaintenanceTasks([declaration(name, fn)]);
      for (let minute = minutes; minute <= 15; minute += minutes) {
        await forceDue([name]);
        await runBudgeted(tasks);
      }
      expect(fn.calls.length).toBe(expectedBatches);
    });
  }
});
