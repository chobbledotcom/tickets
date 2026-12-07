// effects: pure
import type { QuestionAnswerLevel } from "#db/question-types.ts";
import { t } from "#i18n";

/** How often a question asks, in the words the admin pages use. */
export const answerLevelLabel = (level: QuestionAnswerLevel) =>
  t(`questions.answer_level.${level}`);
