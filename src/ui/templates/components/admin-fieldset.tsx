// effects: pure
import type { Child } from "#jsx/jsx-runtime.ts";

/** The legend names the task that these controls share. */
export const AdminFieldset = ({
  children,
  className = "admin-form-section",
  disabled,
  legend,
  legendId,
}: {
  children: Child;
  className?: string | undefined;
  disabled?: boolean | undefined;
  legend: string;
  legendId?: string;
}): JSX.Element => (
  <fieldset class={className} disabled={disabled}>
    <legend id={legendId}>{legend}</legend>
    {children}
  </fieldset>
);
