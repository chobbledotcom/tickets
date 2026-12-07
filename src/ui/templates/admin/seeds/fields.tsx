/** The labelled control of one example-data row field, with its own error
 *  line. The shared form renderer draws the control. */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { Field } from "#shared/forms/field.ts";
import { renderField } from "#shared/forms/rendering.tsx";
import type { SeedProblem } from "#shared/seeds/blueprint.ts";

export type ProblemMap = ReadonlyMap<string, string>;

/** Translate each problem once and key it by its form field. */
export const problemMap = (problems: readonly SeedProblem[]): ProblemMap =>
  new Map(
    problems.map((problem) => [
      problem.field,
      t(problem.key, problem.params ?? {}),
    ]),
  );

/** One row field, and the problem that the check named for it. */
export const SeedField = ({
  field,
  problems,
  value,
}: {
  field: Field;
  problems: ProblemMap;
  value: string;
}): JSX.Element => {
  const error = problems.get(field.name);
  return (
    <>
      <Raw html={renderField(field, value)} />
      {error !== undefined && <small class="field-error">{error}</small>}
    </>
  );
};
