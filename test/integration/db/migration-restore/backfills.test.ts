import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { sql } from "#db/sql.ts";
import {
  executeSql,
  executeWriteBatch,
  migrationById,
  seedSentinelListing,
} from "#test/integration/db/migration-restore/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { expectQueryRows } from "#test-utils/query-rows.ts";
import { plantSumupRecoveryRow, sumupRecoveryRow } from "#test-utils/sumup.ts";

// A retry sees the rows that the first attempt left, not a fresh schema.
describeWithEnv("db > migration backfills", { db: true }, () => {
  it("counts only admitted tickets, even on a second run", async () => {
    const migration = migrationById("2026-09-30_checked_in_count");
    await seedSentinelListing();
    await executeWriteBatch([
      sql`INSERT INTO attendees (id, created) VALUES
        (1, '2026-09-27'), (2, '2026-09-27'), (3, '2026-09-27'), (4, '2026-09-27')`,
      sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity, checked_in)
        VALUES (1, 1, 4, 1), (1, 2, 3, 0), (1, 3, 0, 1), (1, 4, 0, 0)`,
    ]);
    const checkCounts = () =>
      expectQueryRows(
        sql`SELECT attendee_id, checked_in FROM listing_attendees ORDER BY attendee_id`,
        [
          { attendee_id: 1, checked_in: 4 },
          { attendee_id: 2, checked_in: 0 },
          { attendee_id: 3, checked_in: 0 },
          { attendee_id: 4, checked_in: 0 },
        ],
      );

    // The schema hash did not change when the flag became a count.
    await runUpgradeFromRelease("before ticket counts", migration.id);
    await checkCounts();
    await migration.up();
    await checkCounts();
  });

  for (const task of [
    { checkpoint: null, completed_at: null, next_run_at: 123 },
    { checkpoint: "complete", completed_at: 456, next_run_at: 789 },
  ]) {
    const state = task.checkpoint === null ? "unfinished" : "completed";
    it(`preserves the schedule and status of ${state} activity work`, async () => {
      await executeSql(sql`INSERT INTO maintenance_tasks
        (name, checkpoint, completed_at, next_run_at)
        VALUES ('activity_log_backfill', ${task.checkpoint}, ${task.completed_at}, ${task.next_run_at})`);
      for (const id of [
        "2026-07-21_activity_backfill_complete",
        "2026-07-22_maintenance_completion",
      ]) {
        await migrationById(id).up();
        await expectQueryRows(
          sql`SELECT checkpoint, completed_at, next_run_at FROM maintenance_tasks
            WHERE name = 'activity_log_backfill'`,
          [task],
        );
      }
    });
  }

  it("starts login retention at upgrade time only for unstamped rows", async () => {
    const migration = migrationById("2026-08-04_login_attempt_stamp");
    const now = 1_800_000_000_000;
    using clock = new FakeTime(now);
    await executeSql(sql`INSERT INTO login_attempts (ip, attempts, last_attempt)
      VALUES ('legacy', 2, 0), ('stamped', 3, 1700000000000)`);
    const checkStamps = () =>
      expectQueryRows(
        sql`SELECT ip, last_attempt FROM login_attempts ORDER BY ip`,
        [
          { ip: "legacy", last_attempt: now },
          { ip: "stamped", last_attempt: 1_700_000_000_000 },
        ],
      );

    await migration.up();
    await checkStamps();
    clock.tick(1_000);
    await migration.up();
    await checkStamps();
  });

  it("makes live SumUp checkouts due now and never reopens a finished one", async () => {
    const migration = migrationById("2026-08-18_sumup_recovery_state");
    const now = "2026-08-18T12:00:00.000Z";
    using clock = new FakeTime(Date.parse(now));
    await plantSumupRecoveryRow("live", "staged", null);
    await migration.up();
    expect(await sumupRecoveryRow("live")).toEqual({
      nextCheckAt: now,
      state: "waiting",
    });

    await executeSql(sql`UPDATE sumup_checkouts
      SET recovery_state = 'finished', next_check_at = NULL WHERE sumup_id = 'live'`);
    clock.tick(1_000);
    await migration.up();
    expect(await sumupRecoveryRow("live")).toEqual({
      nextCheckAt: null,
      state: "finished",
    });
  });
});
