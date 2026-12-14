/** Deno check verifies these column types without a database. */
import type { Column, Node, None } from "#db/select/shape.ts";

declare function requireId(column: Column<number, number>): void;

declare const plain: Node<"group_listings">;
requireId(plain.groupId);
// @ts-expect-error The group id alone does not join the group.
requireId(plain.group.id);

declare const joined: Node<
  "group_listings",
  { group: None } | { listing: None }
>;
requireId("group" in joined ? joined.group.id : joined.listing.id);

declare const nested: Node<"attendee_answers", { answer: { question: None } }>;
// @ts-expect-error The optional answer makes the question id nullable too.
requireId(nested.answer.question.id);
