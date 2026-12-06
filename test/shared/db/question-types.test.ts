import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  questionAnswerLevelError,
  requireQuestionAnswerLevel,
} from "#db/question-types.ts";

it("names each answer level a question can have", () => {
  expect([
    requireQuestionAnswerLevel("booking"),
    requireQuestionAnswerLevel("listing"),
  ]).toEqual(["booking", "listing"]);
});

it("refuses a level that is not on the list", () => {
  expect(() => requireQuestionAnswerLevel("ticket")).toThrow(
    questionAnswerLevelError,
  );
});
