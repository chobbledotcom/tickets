// effects: pure
import type { Client, InStatement } from "@libsql/client";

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
  let depth = 0;
  for (const part of sql.matchAll(SQL_PARTS)) {
    const word = part[0];
    if (word === "(") depth++;
    else if (word === ")") depth--;
    else if (depth === 0 && (READ.test(word) || WRITE.test(word))) {
      return sql.slice(part.index);
    }
  }
  return sql;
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
