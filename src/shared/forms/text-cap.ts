// effects: pure
/**
 * The one refusal of a text past its length cap. A form box, a record field,
 * and a JSON route all answer with it. So every door uses the same words.
 */

import { t } from "#i18n";
import { errorResult, okResult, type Result } from "#shared/result.ts";

/** One text, the cap it must fit, and the label its refusal names. */
export type CappedText = {
  readonly label: string;
  readonly max: number;
  readonly text: string;
};

/** The refusal of the first text past its cap. Null means each text fits. */
export const tooLongErrorOrNull = (
  texts: readonly CappedText[],
): string | null => {
  const tooLong = texts.find(({ max, text }) => text.length > max);
  if (tooLong === undefined) return null;
  return t("fields.validation.max_length", {
    label: tooLong.label,
    max: tooLong.max,
  });
};

/** The value when each text fits its cap, or the refusal of the first text
 *  past it. */
export const withinCaps = <Value>(
  texts: readonly CappedText[],
  value: Value,
): Result<Value> => {
  const tooLong = tooLongErrorOrNull(texts);
  if (tooLong === null) return okResult(value);
  return errorResult(tooLong);
};
