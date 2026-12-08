// effects: pure
import type { Child } from "#jsx/jsx-runtime.ts";

/** The legend names the task that these controls share. */
export const AdminFieldset = ({
  children,
  className = "admin-form-section",
  legend,
  legendId,
}: {
  children: Child;
  className?: string | undefined;
  legend: string;
  legendId?: string;
}): JSX.Element => (
  <fieldset class={className}>
    <legend id={legendId}>{legend}</legend>
    {children}
  </fieldset>
);
