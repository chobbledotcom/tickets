// effects: pure
/**
 * Listing Defaults settings page.
 *
 * One control per defaultable field, driven by {@link LISTING_DEFAULT_FIELDS}.
 * A field left at "No default" is omitted from the saved blob, so listings keep
 * deciding it themselves; any other value becomes the inherited default.
 */

import { t } from "#i18n";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  LISTING_DEFAULT_FIELDS,
  type ListingDefaultField,
  type ListingDefaultKind,
  type ListingDefaults,
  listingDefaultHintKey,
  listingDefaultInputName,
  listingDefaultLabelKey,
} from "#shared/listing-defaults.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { ListingSectionFieldset } from "#templates/admin/money-summary.tsx";
import { CheckboxLabel } from "#templates/components/aggregate-sections.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import { SelectField } from "#templates/components/select-field.tsx";
import type { AdminSession } from "#types";

const labelFor = (field: ListingDefaultField): string =>
  t(listingDefaultLabelKey(field));

const hintFor = (field: ListingDefaultField): string =>
  t(listingDefaultHintKey(field));

/** Label + control + hint wrapper shared by the single-input controls. */
const LabeledBox = ({
  children,
  hint,
  label,
}: {
  children: JSX.Element;
  hint: string;
  label: string;
}): JSX.Element => (
  <label>
    {label}
    {children}
    <small>{hint}</small>
  </label>
);

const LabeledInput = ({
  children,
  field,
}: {
  children: JSX.Element;
  field: ListingDefaultField;
}): JSX.Element => (
  <LabeledBox hint={hintFor(field)} label={labelFor(field)}>
    {children}
  </LabeledBox>
);

/** The site-wide fallback for a booking button that sets no text itself. */
const BookNowTextControl = ({ value }: { value: string }): JSX.Element => (
  <LabeledBox
    hint={t("listing_defaults.book_now_text.hint")}
    label={t("listing_defaults.book_now_text.label")}
  >
    <input
      maxlength={MAX_INPUT_LENGTH}
      name="bookNowText"
      placeholder={t("listing_defaults.book_now_text.placeholder")}
      type="text"
      value={value}
    />
  </LabeledBox>
);

/** Number input; blank means no default. */
/** A single `<input>` control wrapped in a {@link LabeledInput}: the shared
 *  shape of the number and URL default fields. */
const InputControl = ({
  field,
  type,
  value,
  min,
  placeholder,
}: {
  field: ListingDefaultField;
  type: string;
  value: string;
  min?: number;
  placeholder?: string;
}): JSX.Element => (
  <LabeledInput field={field}>
    <input
      name={listingDefaultInputName(field)}
      type={type}
      value={value}
      {...(min !== undefined ? { min } : {})}
      {...(placeholder !== undefined ? { placeholder } : {})}
    />
  </LabeledInput>
);

const NumberControl = ({
  field,
  value,
}: {
  field: ListingDefaultField;
  value: number | undefined;
}): JSX.Element =>
  InputControl({
    field,
    min: 0,
    type: "number",
    value: value === undefined ? "" : String(value),
  });

/** URL input; blank means no default. */
const UrlControl = ({
  field,
  value,
}: {
  field: ListingDefaultField;
  value: string | undefined;
}): JSX.Element =>
  InputControl({
    field,
    placeholder: t("listing_defaults.url_placeholder"),
    type: "url",
    value: value ?? "",
  });

/** Enable toggle plus the day checkboxes. */
const DaysControl = ({
  field,
  value,
}: {
  field: ListingDefaultField;
  value: string[] | undefined;
}): JSX.Element => (
  <ListingSectionFieldset legend={labelFor(field)}>
    <label>
      <input
        checked={value !== undefined}
        name="defaultBookableDaysEnabled"
        type="checkbox"
        value="1"
      />
      {t("listing_defaults.days_enable")}
    </label>
    {VALID_DAY_NAMES.map((day) => (
      <CheckboxLabel
        checked={value?.includes(day) ?? false}
        label={day}
        name={listingDefaultInputName(field)}
        value={day}
      />
    ))}
    <small>{hintFor(field)}</small>
  </ListingSectionFieldset>
);

/**
 * Hands one kind's stored value to the control that draws it. The map below
 * holds every kind at once, so its value type is every kind's value at once;
 * each control says which one it reads.
 */
const controlFor =
  <TValue,>(
    Control: (props: {
      field: ListingDefaultField;
      value: TValue;
    }) => JSX.Element,
  ) =>
  (
    field: ListingDefaultField,
    value: ListingDefaults[keyof ListingDefaults],
  ): JSX.Element =>
    Control({ field, value: value as TValue });

/** Per-kind control. Keyed by {@link ListingDefaultKind} so a new kind is a
 * compile error here, matching the parser and listing-form formatter. */
const KIND_CONTROLS: Record<
  ListingDefaultKind,
  (
    field: ListingDefaultField,
    value: ListingDefaults[keyof ListingDefaults],
  ) => JSX.Element
> = {
  // Tri-state select: no default / yes / no.
  bool: (field, value) => (
    <LabeledInput field={field}>
      <SelectField
        name={listingDefaultInputName(field)}
        options={[
          { label: t("listing_defaults.no_default"), value: "" },
          { label: t("listing_defaults.bool_yes"), value: "1" },
          { label: t("listing_defaults.bool_no"), value: "0" },
        ]}
        value={value === true ? "1" : value === false ? "0" : ""}
      />
    </LabeledInput>
  ),
  days: controlFor(DaysControl),
  number: controlFor(NumberControl),
  url: controlFor(UrlControl),
};

const DefaultControl = ({
  field,
  defaults,
}: {
  field: ListingDefaultField;
  defaults: ListingDefaults;
}): JSX.Element => KIND_CONTROLS[field.kind](field, defaults[field.key]);

/**
 * Render the Listing Defaults page. The logistics default is only offered when
 * the logistics feature is enabled — a default that can never take effect would
 * just be confusing.
 */
export const adminListingDefaultsPage = (
  session: AdminSession,
  defaults: ListingDefaults,
  hasLogistics: boolean,
  bookNowText: string,
  error?: string,
  success?: string,
): string => {
  const fields = LISTING_DEFAULT_FIELDS.filter(
    (field) => field.field !== "usesLogistics" || hasLogistics,
  );
  const renderField = (field: ListingDefaultField) => (
    <DefaultControl defaults={defaults} field={field} />
  );
  return renderAdminPageSpec({
    body: (
      <SaveForm
        action="/admin/listing-defaults"
        id="listing-defaults"
        submitLabel={t("listing_defaults.save")}
      >
        {/* jscpd:ignore-start -- prose heading/intro shell coincidence */}
        <div class="prose">
          <h2>{t("listing_defaults.title")}</h2>
          <p>{t("listing_defaults.intro")}</p>
        </div>
        {/* jscpd:ignore-end */}
        <ListingSectionFieldset
          legend={t("listing_defaults.book_now_text.title")}
        >
          <p>{t("listing_defaults.book_now_text.intro")}</p>
          <BookNowTextControl value={bookNowText} />
        </ListingSectionFieldset>
        {fields.map(renderField)}
      </SaveForm>
    ),
    flash: { error, success },
    guide: "listings",
    route: "listingDefaults",
    session,
    title: t("listing_defaults.title"),
  });
};
