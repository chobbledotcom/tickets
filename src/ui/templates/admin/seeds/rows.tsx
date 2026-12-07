/** One row for each listing in the example-data draft. The field list is
 *  static data. The shared form renderer draws each labelled control. */

import { t } from "#i18n";
import type { Field } from "#shared/forms/field.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import {
  draftField,
  type ListingDraft,
  rowMarkerField,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import { SEED_MAX_ATTENDEES } from "#shared/seeds/limits.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { type ProblemMap, SeedField } from "./fields.tsx";

type RowSpec = {
  field: keyof ListingDraft;
  hintKey?: string;
  kind: "number" | "text" | "textarea";
  labelKey: string;
  max?: number;
  min?: number;
};

/** The form field of one row spec, under the posted name of its row. */
const rowField = (spec: RowSpec, name: string): Field => ({
  ...(spec.hintKey === undefined ? {} : { hint: t(spec.hintKey) }),
  ...(spec.max === undefined ? {} : { max: spec.max }),
  ...(spec.min === undefined ? {} : { min: spec.min }),
  hintFirst: true,
  label: t(spec.labelKey),
  name,
  type: spec.kind,
});

const removeButton = (command: string, index: number): JSX.Element => (
  <p class="form-actions">
    <SubmitButton
      class="secondary small"
      formNoValidate
      icon="trash-2"
      name={command}
      value={String(index)}
    >
      {t("admin.seeds.remove_row")}
    </SubmitButton>
  </p>
);

/* jscpd:ignore-start -- static field data, not code */
const LISTING_ROW_FIELDS: readonly RowSpec[] = [
  {
    field: "name",
    kind: "text",
    labelKey: "admin.seeds.field.name",
  },
  {
    field: "maxAttendees",
    kind: "number",
    labelKey: "admin.seeds.field.places",
    max: SEED_MAX_ATTENDEES,
    min: 1,
  },
  {
    field: "customers",
    hintKey: "admin.seeds.field.customers_hint",
    kind: "number",
    labelKey: "admin.seeds.field.customers",
    max: SEED_MAX_ATTENDEES,
    min: 0,
  },
  {
    field: "description",
    kind: "textarea",
    labelKey: "admin.seeds.field.description",
  },
  {
    field: "location",
    kind: "text",
    labelKey: "admin.seeds.field.location",
  },
];
/* jscpd:ignore-end */

const REMOVE_COMMAND = "removeListing";

/** Every listing row, ready for its section. */
export const DraftRows = ({
  all,
  problems,
}: {
  all: SeedDraft;
  problems: ProblemMap;
}): JSX.Element => (
  <>
    {all.listings.map((row, index) => (
      <fieldset>
        <legend>{t("admin.seeds.listings.row", { number: index + 1 })}</legend>
        {hiddenInputs([[rowMarkerField("listings", index), "1"]])}
        {LISTING_ROW_FIELDS.map((spec) => (
          <SeedField
            field={rowField(spec, draftField("listings", index, spec.field))}
            problems={problems}
            value={row[spec.field]}
          />
        ))}
        {removeButton(REMOVE_COMMAND, index)}
      </fieldset>
    ))}
  </>
);
