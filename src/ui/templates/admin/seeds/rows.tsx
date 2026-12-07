/** One row for each listing in the example-data draft. The field list is
 *  static data. One renderer turns it into the labelled controls. */

import { t } from "#i18n";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { draftField, type SeedDraft } from "#shared/seeds/draft.ts";
import { SEED_MAX_ATTENDEES } from "#shared/seeds/limits.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { type ProblemMap, SeedControlField } from "./fields.tsx";

type FieldKind = "number" | "text" | "textarea";

type RowSpec = {
  field: string;
  hintKey?: string;
  kind: FieldKind;
  labelKey: string;
  max?: number | string;
  maxlength?: number;
  min?: number | string;
};

const renderField = (
  spec: RowSpec,
  row: object,
  field: string,
  problems: ProblemMap,
): JSX.Element => {
  const value = Reflect.get(row, spec.field);
  return (
    <SeedControlField
      control="input"
      error={problems.get(field)}
      hint={spec.hintKey === undefined ? undefined : t(spec.hintKey)}
      label={t(spec.labelKey)}
      max={spec.max}
      maxlength={spec.maxlength}
      min={spec.min}
      multiline={spec.kind === "textarea"}
      name={field}
      type={spec.kind === "textarea" ? "text" : spec.kind}
      value={String(value)}
    />
  );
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
const LISTING_ROW_FIELDS: readonly RowSpec[] = [
  {
    field: "name",
    kind: "text",
    labelKey: "admin.seeds.field.name",
    maxlength: MAX_INPUT_LENGTH,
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
    maxlength: MAX_TEXTAREA_LENGTH,
  },
  {
    field: "location",
    kind: "text",
    labelKey: "admin.seeds.field.location",
    maxlength: MAX_INPUT_LENGTH,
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
        {LISTING_ROW_FIELDS.map((spec) =>
          renderField(
            spec,
            row,
            draftField("listings", index, spec.field),
            problems,
          ),
        )}
        {removeButton(REMOVE_COMMAND, index)}
      </fieldset>
    ))}
  </>
);
