// effects: pure
/**
 * Labelled text input. `value` is left `undefined` for masked secret fields
 * (renders no `value` attribute). Set `duplicate` to mark the field for the
 * live duplicate-preview script, which finds inputs by their
 * `data-duplicate-field` name.
 */

import type { Child } from "#jsx/jsx-runtime.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { RequiredMark } from "#templates/components/required-mark.tsx";

export const TextField = ({
  label,
  name,
  type,
  value,
  placeholder,
  autocomplete = "off",
  autofocus,
  required,
  duplicate,
  min,
  max,
  maxlength,
  minlength,
  step,
  inputmode,
  pattern,
}: {
  label: Child;
  name: string;
  type: string;
  value?: string | undefined;
  placeholder?: string | undefined;
  autocomplete?: "email" | "off" | undefined;
  autofocus?: boolean | undefined;
  required?: boolean | undefined;
  duplicate?: boolean | undefined;
  /** Numeric bounds for `type="number"` fields (omitted otherwise). A number
   *  renders as its decimal text. The settings POST guard reads the same
   *  value off the field schema. */
  min?: string | number | undefined;
  max?: string | number | undefined;
  /** Longest value the browser accepts: short single-line values are this
   *  component's norm, so the input cap is the default. Browsers ignore
   *  maxlength on the numeric/date types some callers use. */
  maxlength?: number | undefined;
  /** Shortest value the browser accepts (omitted for no minimum). */
  minlength?: number | undefined;
  step?: string | undefined;
  inputmode?: "decimal" | "email" | undefined;
  pattern?: string | undefined;
}): JSX.Element => (
  <label>
    {label}
    <RequiredMark required={required} />
    <input
      autocomplete={autocomplete}
      autofocus={autofocus}
      data-duplicate-field={duplicate ? name : undefined}
      inputmode={inputmode}
      max={max}
      maxlength={maxlength ?? MAX_INPUT_LENGTH}
      min={min}
      minlength={minlength}
      name={name}
      pattern={pattern}
      placeholder={placeholder}
      required={required}
      step={step}
      type={type}
      value={value}
    />
  </label>
);
