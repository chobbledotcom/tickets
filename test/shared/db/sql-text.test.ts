import type { Client } from "@libsql/client";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { isReadSql, sqlOf, writeSqlOf, writesRows } from "#db/sql-text.ts";

describe("SQL text", () => {
  for (const statement of [
    "SELECT ?",
    { args: [2], sql: "SELECT ?" },
    ["SELECT ?", [2]],
  ] satisfies Parameters<Client["batch"]>[0]) {
    it(`reads SQL from ${JSON.stringify(statement)}`, () => {
      expect(sqlOf(statement)).toBe("SELECT ?");
    });
  }

  for (const sql of ["SELECT 1", " \n\tSeLeCt 2", "SELECT(3)"]) {
    it(`recognises a read: ${JSON.stringify(sql)}`, () => {
      expect(isReadSql(sql)).toBe(true);
      expect(writeSqlOf(sql)).toBe(sql);
    });
  }

  for (const [sql, writes] of [
    ["", false],
    ["SELECTED 1", false],
    ["SELECT_1", false],
    ["SELECT$column", false],
    ["UPDATE$column", false],
    ["PRAGMA table_info(listings)", false],
    ["EXPLAIN SELECT 1", false],
    ["INSERT INTO listings VALUES (1)", true],
    ["UPDATE listings SET id = 2", true],
    ["DELETE FROM listings", true],
    ["REPLACE INTO listings VALUES (1)", true],
  ] as const) {
    it(`does not classify non-SELECT SQL as a read: ${JSON.stringify(sql)}`, () => {
      expect(isReadSql(sql)).toBe(false);
      expect(writesRows(sql)).toBe(writes);
      expect(writeSqlOf(sql)).toBe(sql);
    });
  }

  for (const comment of ["-- comment\n", "/* comment */ "]) {
    it(`classifies reads and writes after ${JSON.stringify(comment)}`, () => {
      expect(isReadSql(`${comment}SELECT 1`)).toBe(true);
      const update = "UPDATE listings SET id = 2";
      expect(writeSqlOf(comment + update)).toBe(update);
      expect(isReadSql(comment + update)).toBe(false);
      expect(writesRows(comment + update)).toBe(true);
    });
  }

  for (const prefix of [
    "WITH chosen AS (SELECT 1) ",
    "WITH chosen AS (WITH nested AS (SELECT 1) SELECT * FROM nested) ",
    "WITH a$SELECT AS (SELECT 1), \u03b1SELECT\u03b2 AS (SELECT 2) ",
    "WITH update$items AS (SELECT 1), delete\u03b1 AS (SELECT 2) ",
    "WITH chosen AS (SELECT ') SELECT' AS name /* ) SELECT */ -- ) SELECT\n) ",
    'WITH "SELECT"("column") AS (SELECT 1), [INSERT] AS (SELECT 2), `UPDATE` AS (SELECT 3) ',
    " \nwith chosen AS (SELECT (1)), other AS (SELECT 2)\n",
    "WITH RECURSIVE chosen(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM chosen WHERE id < 3) ",
  ]) {
    for (const command of [
      "SELECT * FROM chosen",
      "INSERT INTO listings SELECT * FROM chosen",
      "UPDATE listings SET id = 2",
      "DELETE FROM listings",
      "REPLACE INTO listings SELECT * FROM chosen",
    ]) {
      it(`classifies the final command in ${prefix}${command}`, () => {
        expect(writeSqlOf(prefix + command)).toBe(command);
        expect(isReadSql(prefix + command)).toBe(command.startsWith("SELECT"));
        expect(writesRows({ sql: prefix + command })).toBe(
          !command.startsWith("SELECT"),
        );
      });
    }
  }

  it("leaves an incomplete CTE unchanged", () => {
    const sql = "WITH chosen AS (SELECT 1)";
    expect(writeSqlOf(sql)).toBe(sql);
    expect(isReadSql(sql)).toBe(false);
  });
});
