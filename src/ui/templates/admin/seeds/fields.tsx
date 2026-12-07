/** Small form pieces shared by the example-data rows. */

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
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

/** A field's hint line, or nothing. */
const SeedHint = ({
  hint,
}: {
  hint?: string | undefined;
}): JSX.Element | null => (hint === undefined ? null : <small>{hint}</small>);

/** A transparent wrapper for the control inside a label. */
const SeedBody = ({ children }: { children: Child }): JSX.Element => (
  <>{children}</>
);

/** One labelled control with its hint and its own error line. */
export const SeedField = ({
  children,
  error,
  hint,
  label,
}: {
  children: Child;
  error?: string | undefined;
  hint?: string | undefined;
  label: string;
}): JSX.Element => (
  <label>
    <span>{label}</span>
    <SeedHint hint={hint} />
    <SeedBody>{children}</SeedBody>
    {error !== undefined && <small class="field-error">{error}</small>}
  </label>
);

type ChoiceFieldProps = {
  error?: string | undefined;
  hint?: string | undefined;
  label: string;
  name: string;
};

type ValueFieldProps = ChoiceFieldProps & { value: string };

type InputControlProps = ValueFieldProps & {
  control: "input";
  max?: number | string | undefined;
  maxlength?: number | undefined;
  min?: number | string | undefined;
  multiline?: boolean | undefined;
  type?: "date" | "number" | "text" | "url" | undefined;
};

/** One input or text area, with the shared label, hint, and error. */
export const SeedControlField = (props: InputControlProps): JSX.Element => (
  <SeedField error={props.error} hint={props.hint} label={props.label}>
    {props.multiline === true ? (
      <textarea
        id={fieldId(props.name)}
        maxlength={props.maxlength}
        name={props.name}
      >
        <Raw html={escapeHtml(props.value)} />
      </textarea>
    ) : (
      <input
        id={fieldId(props.name)}
        max={props.max}
        maxlength={props.maxlength}
        min={props.min}
        name={props.name}
        type={props.type ?? "text"}
        value={props.value}
      />
    )}
  </SeedField>
);

/** The HTML id of one row field. Dots are valid in an id, but hyphens are
 *  easier to target. */
export const fieldId = (name: string): string => name.replaceAll(".", "-");
