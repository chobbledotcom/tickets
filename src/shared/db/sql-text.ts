// effects: pure
import type { Client, InStatement } from "@libsql/client";
import { runningReduce } from "@std/collections/running-reduce";
import { zip } from "@std/collections/zip";
import { parenDelta } from "#shared/top-level-commas.ts";

const SQL_PARTS =
  /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[()]|[\w$\u0080-\uffff]+/g;
const READ = /^\s*SELECT(?![\w$\u0080-\uffff])/i;
const WRITE = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)(?![\w$\u0080-\uffff])/i;
const LEADING_COMMENTS = /^\s*(?:(?:--[^\r\n]*|\/\*[\s\S]*?\*\/)\s*)+/;

/** Read the final statement after a CTE for write detection and safe read retries. */
export const writeSqlOf = (statement: string): string => {
  const sql = statement.replace(LEADING_COMMENTS, "");
  if (!/^\s*WITH\b/i.test(sql)) return sql;
  // The SDK has no SQL parser. Ignore quoted text and comments, and count
  // parentheses so a nested SELECT cannot hide the final write command.
  const parts = [...sql.matchAll(SQL_PARTS)];
  const depths = runningReduce(
    parts,
    (depth, part) => depth + parenDelta(part[0]),
    0,
  );
  const found = zip(parts, depths).find(
    ([part, depth]) =>
      depth === 0 && (READ.test(part[0]) || WRITE.test(part[0])),
  );
  return found ? sql.slice(found[0].index) : sql;
};

export const sqlOf = (
  statement: Parameters<Client["batch"]>[0][number],
): string =>
  typeof statement === "string"
    ? statement
    : Array.isArray(statement)
      ? statement[0]
      : statement.sql;

export const isReadSql = (sql: string): boolean => READ.test(writeSqlOf(sql));

export const writesRows = (statement: InStatement): boolean =>
  WRITE.test(writeSqlOf(sqlOf(statement)));
