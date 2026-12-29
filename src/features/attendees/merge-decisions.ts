// effects: pure
/** The operator's contact and answer choices of a merge, applied to the
 * target's values. */

import { mapNotNullish } from "#fp";
import type {
  AttendeeMergeDecisionInput,
  AttendeeMergeDiff,
  AttendeeMergeDiffAnswerItem,
  MergeAnswerChoice,
} from "./merge-types.ts";

/** What one answer decision does to the target answer. */
type AnswerChoice = {
  answerId: number | null;
  kind: "cleared" | "kept" | "taken";
};

/** Whether the target takes the source answer: the operator chose it in a
 * conflict, or only the source has an answer. */
const takesSourceAnswer = (
  item: AttendeeMergeDiffAnswerItem,
  choice: MergeAnswerChoice | undefined,
): boolean =>
  item.conflict ? choice === "source" : item.targetAnswerId === null;

const answerChoice = (
  item: AttendeeMergeDiffAnswerItem,
  decision: AttendeeMergeDecisionInput,
): AnswerChoice => {
  const choice = decision.answers[String(item.questionId)];
  if (item.sourceAnswerId !== null && takesSourceAnswer(item, choice)) {
    return { answerId: item.sourceAnswerId, kind: "taken" };
  }
  // Only a conflict can clear. Every other case keeps the target answer.
  return item.conflict && choice === "clear"
    ? { answerId: null, kind: "cleared" }
    : { answerId: item.targetAnswerId, kind: "kept" };
};

/** Use exactly the reviewed answers, not a second read of the target. */
export const applyAnswerDecisions = (
  diff: AttendeeMergeDiff,
  decision: AttendeeMergeDecisionInput,
) => {
  const choices = diff.answerItems.map((item) => answerChoice(item, decision));
  return {
    answerIds: mapNotNullish((choice: AnswerChoice) => choice.answerId)(
      choices,
    ),
    answersCleared: choices.filter((choice) => choice.kind === "cleared")
      .length,
    answersTakenFromSource: choices.filter((choice) => choice.kind === "taken")
      .length,
  };
};
