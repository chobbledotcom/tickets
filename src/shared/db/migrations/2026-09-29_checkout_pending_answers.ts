import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-09-29_checkout_pending_answers",
  "Retain the checkout answer migration marker. Answers are sealed with the order.",
  {},
);
