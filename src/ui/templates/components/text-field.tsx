// effects: pure
/**
 * A labelled text input — `<label>{label}<input autocomplete="off" …/></label>`.
 * Admin settings forms share this wrapper for business-email, embed-hosts,
 * SMS-gateway, and wallet fields so the label and input scaffold cannot drift.
 * The duplicate-group form reuses it via `autofocus`, `required`, and
 * `duplicate`.
 *
 * `value` is left `undefined` for masked secret fields (renders no `value`
 * attribute). Set `duplicate` to mark the field for the live duplicate-preview
 * script, which finds inputs by their `data-duplicate-field` name.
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
  inputmode?: "decimal" | undefined;
  pattern?: string | undefined;
}): JSX.Element => (
  <label>
    {label}
    <RequiredMark required={required} />
    <input
      autocomplete="off"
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
