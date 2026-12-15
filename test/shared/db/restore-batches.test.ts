import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  insertTableOrNull,
  RESTORE_BATCH_BYTE_LIMIT,
  restoreBatches,
} from "#db/restore-batches.ts";
import { DELETE_CONTENT_REVISION } from "#db/revision-sql.ts";
import { type SqlStatement, sqlFromDump } from "#db/sql.ts";

const settingsInsert = (index: number, value = "v"): SqlStatement =>
  sqlFromDump(
    `INSERT INTO settings (key, value) VALUES ('k_${index}', '${value}');`,
  );

const holidayInsert = (index: number): SqlStatement =>
  sqlFromDump(
    `INSERT INTO holidays (name, start_date, end_date) VALUES ('h_${index}', '2026-01-01', '2026-01-02');`,
  );

describe("db > restore batches", () => {
  it("extracts the target table name from INSERT statements only", () => {
    expect(
      insertTableOrNull("INSERT INTO settings (key, value) VALUES ('a', 'b');"),
    ).toBe("settings");
    expect(
      insertTableOrNull("insert  into \"holidays\" (name) VALUES ('x');"),
    ).toBe("holidays");
    expect(insertTableOrNull("DELETE FROM settings;")).toBeNull();
    expect(insertTableOrNull("UPDATE settings SET value = 'x';")).toBeNull();
  });

  it("appends DELETE_CONTENT_REVISION to each batch with a settings insert while keeping size at most 50", () => {
    const [first, ...rest] = Array.from({ length: 50 }, (_, index) =>
      settingsInsert(index),
    );
    const batches = restoreBatches([first!, ...rest]);

    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(50);
    expect(batches[0]?.at(-1)).toBe(DELETE_CONTENT_REVISION);
    expect(batches[1]).toEqual([settingsInsert(49), DELETE_CONTENT_REVISION]);
  });

  it("leaves non-settings batches at full 50-statement capacity without DELETE_CONTENT_REVISION", () => {
    const [first, ...rest] = Array.from({ length: 50 }, (_, index) =>
      holidayInsert(index),
    );
    const batches = restoreBatches([first!, ...rest]);

    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(50);
    expect(batches[0]?.includes(DELETE_CONTENT_REVISION)).toBe(false);
  });

  it("flushes a 49-statement non-settings batch before starting a batch for a settings insert", () => {
    const [first, ...rest] = [
      ...Array.from({ length: 49 }, (_, index) => holidayInsert(index)),
      settingsInsert(0),
    ];
    const batches = restoreBatches([first!, ...rest]);

    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(49);
    expect(batches[0]?.includes(DELETE_CONTENT_REVISION)).toBe(false);
    expect(batches[1]).toEqual([settingsInsert(0), DELETE_CONTENT_REVISION]);
  });

  it("splits batches when combined UTF-8 bytes exceed RESTORE_BATCH_BYTE_LIMIT", () => {
    // Two ~1 KiB statements stay together (their product exceeds 512 KiB, their sum does not).
    const smallA = holidayInsert(0);
    const smallB = settingsInsert(0, "x".repeat(1_000));
    const smallC = settingsInsert(1, "y".repeat(1_000));
    expect(restoreBatches([smallA, smallB, smallC])).toEqual([
      [smallA, smallB, smallC, DELETE_CONTENT_REVISION],
    ]);

    // Three ~200 KiB statements (using 2-byte UTF-8 chars) pack 2 into batch 1 and 1 into batch 2.
    const thirdPlus = "é".repeat(Math.floor(RESTORE_BATCH_BYTE_LIMIT / 5));
    const first = settingsInsert(0, thirdPlus);
    const second = settingsInsert(1, thirdPlus);
    const third = settingsInsert(2, thirdPlus);
    expect(restoreBatches([first, second, third])).toEqual([
      [first, second, DELETE_CONTENT_REVISION],
      [third, DELETE_CONTENT_REVISION],
    ]);
  });
});
