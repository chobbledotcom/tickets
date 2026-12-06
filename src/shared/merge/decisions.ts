/** The operator's contact and answer choices of a merge, applied to the
 * target's values. */

import { getAttendeeAnswersByQuestion } from "#db/questions/attendee-answers/reads.ts";
import type { ContactInfoKey } from "#shared/contact-info.ts";
import type {
  AttendeeMergeDecisionInput,
  AttendeeMergeDiff,
  AttendeeMergeDiffAnswerItem,
  MergeAnswerChoice,
} from "#shared/merge/attendee-merge-types.ts";

/** The contact fields the operator takes from the source. `updateTargetPii`
 *  writes them. */
export const piiFieldsTakenFromSource = (
  diff: AttendeeMergeDiff,
  decision: AttendeeMergeDecisionInput,
): ContactInfoKey[] =>
  diff.piiFields
    .filter((field) => decision.pii[field.field] === "source")
    .map((field) => field.field);

/** What one answer decision does to the target answer. */
type AnswerChoice =
  | { kind: "cleared" }
  | { kind: "kept" }
  | { answerId: number; kind: "taken" };

/** The answer decision that keeps the target answer. An explicit "target"
 * choice, the default choice, or no conflict all reach it. */
const KEEP_TARGET_ANSWER: AnswerChoice = { kind: "kept" };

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
    ? { kind: "cleared" }
    : KEEP_TARGET_ANSWER;
};

/** Apply all answer decisions — returns final answer map and summary counts */
export const applyAnswerDecisions = async (
  targetId: number,
  diff: AttendeeMergeDiff,
  decision: AttendeeMergeDecisionInput,
): Promise<{
  finalAnswers: Map<number, number>;
  answersKept: number;
  answersTakenFromSource: number;
  answersCleared: number;
}> => {
  const targetAnswers = await getAttendeeAnswersByQuestion(targetId);
  const choices = diff.answerItems.map(
    (item) => [item.questionId, answerChoice(item, decision)] as const,
  );
  const kinds = choices.map(([, choice]) => choice.kind);
  const cleared = new Set(
    choices
      .filter(([, choice]) => choice.kind === "cleared")
      .map(([qid]) => qid),
  );
  // The target's answers are the base. A taken answer replaces the target
  // answer of its question.
  const finalAnswers = new Map(
    [
      ...[...targetAnswers].map(
        ([qid, { answerId }]) => [qid, answerId] as const,
      ),
      ...choices.flatMap(([qid, choice]) =>
        choice.kind === "taken" ? [[qid, choice.answerId] as const] : [],
      ),
    ].filter(([qid]) => !cleared.has(qid)),
  );

  return {
    answersCleared: kinds.filter((kind) => kind === "cleared").length,
    answersKept: kinds.filter((kind) => kind === "kept").length,
    answersTakenFromSource: kinds.filter((kind) => kind === "taken").length,
    finalAnswers,
  };
};
