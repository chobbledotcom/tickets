import type { Child } from "#jsx/jsx-runtime.ts";

/** Bespoke forms followed by the forms that a theme's schema declares. */
export const SettingsFormsBlock = ({
  custom,
  forms,
}: {
  custom: readonly Child[];
  forms: JSX.Element;
}): JSX.Element => (
  <>
    {custom}
    {forms}
  </>
);
