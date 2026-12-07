/** One row for each listing, group, and review in the example-data draft.
 *  The field lists are static data. The shared form renderer draws each labelled control. */

import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import type { Field, FieldOption } from "#shared/forms/field.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import {
  type DraftKind,
  draftField,
  REMOVE_COMMANDS,
  rowMarkerField,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import { SEED_MAX_ATTENDEES } from "#shared/seeds/limits.ts";
import { MAX_RATING } from "#shared/validation/rating.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { checkboxField } from "#templates/fields/checkbox-field.ts";
import {
  catalogLabel,
  picklistOptions,
} from "#templates/fields/picklist-options.ts";
import { ListingTypeSchema, MAX_DURATION_DAYS } from "#types";
import { type ProblemMap, SeedField } from "./fields.tsx";

type OptionSource = "groups" | "listings" | "listingType";

type RowSpec<Row> = {
  field: keyof Row & string;
  hintKey?: string;
  labelKey: string;
} & (
  | { kind: "checkbox" | "date" | "text" | "textarea" | "url" }
  | { kind: "number"; max: number; min: number }
  | { kind: "checkbox-group" | "select"; options: OptionSource }
);

/** One choice for each row of a kind. A row without a name shows its row
 *  heading. */
const rowOptions =
  (kind: "groups" | "listings") =>
  (draft: SeedDraft): FieldOption<string>[] =>
    draft[kind].map((row, index) => ({
      label:
        row.name.trim() === ""
          ? t(`admin.seeds.${kind}.row`, { number: index + 1 })
          : row.name,
      value: String(index),
    }));

/** The choices of each select box and each set of tick boxes. */
const OPTIONS: Record<
  OptionSource,
  (draft: SeedDraft) => readonly FieldOption<string>[]
> = {
  groups: rowOptions("groups"),
  listings: rowOptions("listings"),
  listingType: () =>
    picklistOptions(ListingTypeSchema, catalogLabel("fields.listing.type")),
};

/** The form field of one row spec, under the posted name of its row. A choice
 *  with nothing to choose from has no field. */
const rowField = <Row,>(
  spec: RowSpec<Row>,
  name: string,
  draft: SeedDraft,
): Field | null => {
  const hint = spec.hintKey === undefined ? "" : t(spec.hintKey);
  const label = t(spec.labelKey);
  if (spec.kind === "checkbox") {
    return checkboxField(name, { hint, label: "", optionLabel: label });
  }
  const labelled = { hint, hintFirst: true, label, name };
  if (spec.kind === "select" || spec.kind === "checkbox-group") {
    const [first, ...rest] = OPTIONS[spec.options](draft);
    return first === undefined
      ? null
      : { ...labelled, options: [first, ...rest], type: spec.kind };
  }
  return spec.kind === "number"
    ? { ...labelled, max: spec.max, min: spec.min, type: "number" }
    : { ...labelled, type: spec.kind };
};

/** The value that the control of one row field shows. A ticked box holds
 *  "1". A set of tick boxes holds its ticked values with commas between. */
const controlValue = (value: boolean | number[] | string): string => {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "1" : "";
  return value.join(",");
};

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
const ROW_FIELDS: {
  [Kind in DraftKind]: readonly RowSpec<SeedDraft[Kind][number]>[];
} = {
  groups: [
    {
      field: "name",
      kind: "text",
      labelKey: "admin.seeds.field.name",
    },
    {
      field: "description",
      kind: "textarea",
      labelKey: "admin.seeds.field.description",
    },
    {
      field: "hidden",
      kind: "checkbox",
      labelKey: "admin.seeds.field.hidden",
    },
    {
      field: "isPackage",
      hintKey: "admin.seeds.field.package_hint",
      kind: "checkbox",
      labelKey: "admin.seeds.field.package",
    },
    {
      field: "members",
      hintKey: "admin.seeds.field.members_hint",
      kind: "checkbox-group",
      labelKey: "admin.seeds.field.members",
      options: "listings",
    },
  ],
  listings: [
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
  ],
  reviews: [
    { field: "name", kind: "text", labelKey: "reviews.field.name" },
    {
      field: "rating",
      kind: "number",
      labelKey: "reviews.field.rating",
      max: MAX_RATING,
      min: 1,
    },
    { field: "date", kind: "date", labelKey: "reviews.field.date" },
    {
      field: "text",
      hintKey: "reviews.field.text_hint",
      kind: "textarea",
      labelKey: "reviews.field.text",
    },
    {
      field: "url",
      hintKey: "reviews.field.url_hint",
      kind: "url",
      labelKey: "reviews.field.url",
    },
    {
      field: "listings",
      hintKey: "admin.seeds.field.about_hint",
      kind: "checkbox-group",
      labelKey: "admin.seeds.field.about_listings",
      options: "listings",
    },
    {
      field: "groups",
      hintKey: "admin.seeds.field.about_hint",
      kind: "checkbox-group",
      labelKey: "admin.seeds.field.about_groups",
      options: "groups",
    },
  ],
};
/* jscpd:ignore-end */

/** The control value of each field of one row. */
const controlValues = (
  row: SeedDraft[DraftKind][number],
): Map<string, string> =>
  new Map(
    Object.entries(row).map(([field, value]) => [field, controlValue(value)]),
  );

/** Every row of one kind, drawn from its field list and ready for its
 *  section. `ROW_FIELDS` proves that each field is a field of its row. */
export const DraftRows = ({
  all,
  kind,
  problems,
}: {
  all: SeedDraft;
  kind: DraftKind;
  problems: ProblemMap;
}): JSX.Element => {
  const specs: readonly RowSpec<Record<string, unknown>>[] = ROW_FIELDS[kind];
  return (
    <>
      {all[kind].map((row, index) => {
        const values = controlValues(row);
        return (
          <fieldset>
            <legend>
              {t(`admin.seeds.${kind}.row`, { number: index + 1 })}
            </legend>
            {hiddenInputs([[rowMarkerField(kind, index), "1"]])}
            {specs.map((spec) => {
              const field = rowField(
                spec,
                draftField(kind, index, spec.field),
                all,
              );
              return (
                field !== null && (
                  <SeedField
                    field={field}
                    problems={problems}
                    value={requiredMapValue(values, spec.field)}
                  />
                )
              );
            })}
            {removeButton(REMOVE_COMMANDS[kind], index)}
          </fieldset>
        );
      })}
    </>
  );
};
