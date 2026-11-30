/** The operator's contact and answer choices of a merge, applied to the
 * target's values. */

import { getAttendeeAnswersByQuestion } from "#db/questions/attendee-answers/reads.ts";
import type { ContactInfoKey } from "#shared/contact-info.ts";
import type {
  AttendeeMergeDecisionInput,
  AttendeeMergeDiff,
  AttendeeMergeDiffAnswerItem,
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

/** Take the source answer, and count it as taken. */
const takeSourceAnswer = (
  finalAnswers: Map<number, number>,
  qid: number,
  sourceAnswerId: number,
): { kept: number; taken: number; cleared: number } => {
  finalAnswers.set(qid, sourceAnswerId);
  return { cleared: 0, kept: 0, taken: 1 };
};

/** The answer decision that keeps the target answer. An explicit "target"
 * choice, the default choice, or no conflict all reach it. */
const KEEP_TARGET_ANSWER = { cleared: 0, kept: 1, taken: 0 } as const;

const applyAnswerDecision = (
  item: AttendeeMergeDiffAnswerItem,
  decision: AttendeeMergeDecisionInput,
  finalAnswers: Map<number, number>,
): { kept: number; taken: number; cleared: number } => {
  const qid = item.questionId;
  const choice = decision.answers[String(qid)];

  if (item.conflict) {
    if (choice === "source" && item.sourceAnswerId !== null) {
      return takeSourceAnswer(finalAnswers, qid, item.sourceAnswerId);
    }
    if (choice === "clear") {
      finalAnswers.delete(qid);
      return { cleared: 1, kept: 0, taken: 0 };
    }
    // "target" or default — keep target
    return KEEP_TARGET_ANSWER;
  }
  if (item.sourceAnswerId !== null && item.targetAnswerId === null) {
    // Only the source has an answer, so the target adopts it.
    return takeSourceAnswer(finalAnswers, qid, item.sourceAnswerId);
  }
  // Target has an answer (diff items require at least one side non-null and
  // the conflict/source-only branches are exhausted).
  return KEEP_TARGET_ANSWER;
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

  // Start with target's answers as the base
  const finalAnswers = new Map<number, number>();
  for (const [qid, { answerId }] of targetAnswers) {
    finalAnswers.set(qid, answerId);
  }

  let answersKept = 0;
  let answersTakenFromSource = 0;
  let answersCleared = 0;

  for (const item of diff.answerItems) {
    const delta = applyAnswerDecision(item, decision, finalAnswers);
    answersKept += delta.kept;
    answersTakenFromSource += delta.taken;
    answersCleared += delta.cleared;
  }

  return { answersCleared, answersKept, answersTakenFromSource, finalAnswers };
};
