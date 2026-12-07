/** One row for each listing in the example-data draft. The field list is
 *  static data. The shared form renderer draws each labelled control. */

import { t } from "#i18n";
import type { ChoiceOptions, Field } from "#shared/forms/field.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import {
  draftField,
  type ListingDraft,
  rowMarkerField,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import { SEED_MAX_ATTENDEES } from "#shared/seeds/limits.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { checkboxField } from "#templates/fields/checkbox-field.ts";
import {
  catalogLabel,
  picklistOptions,
} from "#templates/fields/picklist-options.ts";
import { ListingTypeSchema, MAX_DURATION_DAYS } from "#types";
import { type ProblemMap, SeedField } from "./fields.tsx";

type OptionSource = "listingType";

type RowSpec = {
  field: keyof ListingDraft;
  hintKey?: string;
  labelKey: string;
} & (
  | { kind: "checkbox" | "date" | "text" | "textarea" }
  | { kind: "number"; max: number; min: number }
  | { kind: "select"; options: OptionSource }
);

/** The choices of each select box. */
const OPTIONS: Record<OptionSource, () => ChoiceOptions> = {
  listingType: () =>
    picklistOptions(ListingTypeSchema, catalogLabel("fields.listing.type")),
};

/** The form field of one row spec, under the posted name of its row. */
const rowField = (spec: RowSpec, name: string): Field => {
  const hint = spec.hintKey === undefined ? "" : t(spec.hintKey);
  const label = t(spec.labelKey);
  if (spec.kind === "checkbox") {
    return checkboxField(name, { hint, label: "", optionLabel: label });
  }
  const labelled = { hint, hintFirst: true, label, name };
  if (spec.kind === "select") {
    return { ...labelled, options: OPTIONS[spec.options](), type: "select" };
  }
  return spec.kind === "number"
    ? { ...labelled, max: spec.max, min: spec.min, type: "number" }
    : { ...labelled, type: spec.kind };
};

/** The value that the control of one row field shows. A ticked box holds
 *  "1". */
const boxValue = (value: boolean | string): string =>
  typeof value === "string" ? value : value ? "1" : "";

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
    field: "listingType",
    hintKey: "admin.seeds.field.listing_type_hint",
    kind: "select",
    labelKey: "admin.seeds.field.listing_type",
    options: "listingType",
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
  {
    field: "date",
    hintKey: "admin.seeds.field.date_hint",
    kind: "date",
    labelKey: "admin.seeds.field.date",
  },
  {
    field: "durationDays",
    hintKey: "admin.seeds.field.duration_hint",
    kind: "number",
    labelKey: "admin.seeds.field.duration",
    max: MAX_DURATION_DAYS,
    min: 1,
  },
  {
    field: "customisableDays",
    hintKey: "admin.seeds.field.customisable_hint",
    kind: "checkbox",
    labelKey: "admin.seeds.field.customisable",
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
            value={boxValue(row[spec.field])}
          />
        ))}
        {removeButton(REMOVE_COMMAND, index)}
      </fieldset>
    ))}
  </>
);
