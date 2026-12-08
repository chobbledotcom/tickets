// effects: pure
/** A generic settings-form checkbox, shared by the settings forms. */

import type { ExclusivePair } from "#shared/forms/field.ts";

/** A checkbox that posts `true` when ticked, with its label text beside it.
 * `labelClass` styles the wrapping label (omitted for an unstyled label). */
/* jscpd:ignore-start -- props signature coincidence with MaskedInput */
export const SettingsCheckbox = ({
  checked,
  name,
  label,
  labelClass,
  exclusive,
}: {
  checked: boolean;
  name: string;
  label: string;
  labelClass?: string | undefined;
  exclusive?: ExclusivePair | undefined;
}): JSX.Element => (
  /* jscpd:ignore-end */
  <label class={labelClass}>
    <input
      checked={checked}
      {...(exclusive === undefined
        ? {}
        : {
            "data-exclusive-why": exclusive.why,
            "data-exclusive-with": exclusive.other,
          })}
      name={name}
      type="checkbox"
      value="true"
    />{" "}
    {label}
  </label>
);
