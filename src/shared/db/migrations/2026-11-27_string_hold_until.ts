import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-11-27_string_hold_until",
  "Retain the string hold migration marker. Pending answers are sealed with the order.",
  {},
);
