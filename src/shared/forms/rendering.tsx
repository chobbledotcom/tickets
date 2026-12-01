import { isNotNullish, joinStrings, map, pipe } from "#fp";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { datetimePartNames } from "#shared/forms/datetime-parts.ts";
import {
  type ChoiceField,
  effectiveMaxLength,
  type Field,
  type InputField,
  requireCheckboxOptions,
  type TextareaField,
} from "#shared/forms/field.ts";
import { getSavedFieldValue } from "#shared/forms/saved-data.ts";
import type { FieldValues } from "#shared/forms/values.ts";
import { commaParts } from "#shared/split.ts";
import { PriceInput } from "#templates/components/price-input.tsx";
import { RequiredMark } from "#templates/components/required-mark.tsx";

export type SelectOption = {
  value: string;
  label: string;
  selected?: boolean;
};

export const renderSelectOptions = (options: readonly SelectOption[]): string =>
  options
    .map(
      (option) =>
        `<option value="${escapeHtml(option.value)}"${
          option.selected ? " selected" : ""
        }>${escapeHtml(option.label)}</option>`,
    )
    .join("");

/** The `data-*` attributes a declared either/or pair renders onto the field's
 *  input: the spelling the paired-controls script reads, written once. */
const dataAttributeString = (field: Field): string =>
  Object.entries(
    field.exclusive === undefined
      ? {}
      : {
          "exclusive-why": field.exclusive.why,
          "exclusive-with": field.exclusive.other,
        },
  )
    .map(([key, value]) => ` data-${key}="${escapeHtml(value)}"`)
    .join("");

const renderCheckboxGroup = (
  name: string,
  options: readonly { value: string; label: string }[],
  selectedValues: Set<string>,
  dataAttrs: string,
  disabled: boolean,
): string =>
  `<div class="checkboxes">${options
    .map(
      (option) =>
        `<label><input type="checkbox" name="${escapeHtml(name)}" value="${escapeHtml(
          option.value,
        )}"${
          selectedValues.has(option.value) ? " checked" : ""
        }${disabled ? " disabled" : ""}${dataAttrs}> ${escapeHtml(option.label)}</label>`,
    )
    .join("")}</div>`;

const renderDatetimeInputs = (
  name: string,
  { date, time }: { date: string; time: string },
  disabled: boolean,
): string => {
  const parts = datetimePartNames(name);
  return (
    `<input type="date" name="${escapeHtml(
      parts.date,
    )}" placeholder="Date" aria-label="Date"${
      date ? ` value="${escapeHtml(date)}"` : ""
    }${disabled ? " disabled" : ""}>` +
    `<input type="time" name="${escapeHtml(
      parts.time,
    )}" placeholder="Time" aria-label="Time"${
      time ? ` value="${escapeHtml(time)}"` : ""
    }${disabled ? " disabled" : ""}>`
  );
};

const splitDatetime = (value: string): { date: string; time: string } => {
  if (!value) return { date: "", time: "" };
  const [date = "", time = ""] = value.split("T");
  return { date, time };
};

const rawField = (html: string): JSX.Element => <Raw html={html} />;

/** The attributes a single-line box and a text area both take. */
const sharedBoxAttributes = (field: InputField | TextareaField) => ({
  autocomplete: field.autocomplete,
  disabled: field.disabled,
  id: field.id,
  maxlength: effectiveMaxLength(field),
  name: field.name,
  placeholder: field.placeholder,
  required: field.required,
});

const renderTextareaInput = (
  field: TextareaField,
  value: string,
): JSX.Element => (
  <textarea
    {...sharedBoxAttributes(field)}
    data-markdown-preview={field.markdown || undefined}
  >
    <Raw html={escapeHtml(value)} />
  </textarea>
);

const renderChoiceFieldInput = (
  field: ChoiceField<"select" | "checkbox-group">,
  value: string,
): JSX.Element => {
  if (field.type === "select") {
    return rawField(
      `<select name="${escapeHtml(field.name)}" id="${escapeHtml(
        field.id ?? field.name,
      )}"${field.required ? " required" : ""}${
        field.disabled ? " disabled" : ""
      }>${renderSelectOptions(
        field.options.map((option) => ({
          ...option,
          selected: option.value === value,
        })),
      )}</select>`,
    );
  }
  requireCheckboxOptions(field.label, field.options);
  return rawField(
    renderCheckboxGroup(
      field.name,
      field.options,
      new Set(commaParts(value)),
      dataAttributeString(field),
      field.disabled === true,
    ),
  );
};

const renderSpecialFieldInput = (
  field: InputField,
  value: string,
): JSX.Element | null => {
  if (field.type === "datetime") {
    return (
      <Raw
        html={renderDatetimeInputs(
          field.name,
          splitDatetime(value),
          field.disabled === true,
        )}
      />
    );
  }
  if (field.type === "money") {
    return PriceInput({
      ...(field.disabled ? { disabled: true } : {}),
      name: field.name,
      ...(field.id ? { id: field.id } : {}),
      ...(field.min === undefined ? {} : { min: field.min }),
      ...(field.required ? { required: true } : {}),
      ...(value ? { value } : {}),
    });
  }
  return null;
};

const renderFieldInput = (field: Field, value: string): JSX.Element => {
  if (field.type === "textarea") return renderTextareaInput(field, value);
  if (field.type === "select" || field.type === "checkbox-group") {
    return renderChoiceFieldInput(field, value);
  }
  if (field.type === "file") {
    return (
      <input
        accept={field.accept}
        disabled={field.disabled}
        id={field.id}
        name={field.name}
        required={field.required}
        type="file"
      />
    );
  }
  const special = renderSpecialFieldInput(field, value);
  if (special) return special;
  return (
    <input
      {...sharedBoxAttributes(field)}
      autofocus={field.autofocus}
      inputmode={field.inputmode}
      max={field.max}
      min={field.min}
      minlength={field.minlength}
      pattern={field.pattern}
      title={field.title}
      type={field.type}
      value={value || undefined}
    />
  );
};

const selectOptionHints = (field: Field): JSX.Element | null => {
  if (field.type !== "select" || !field.options.some((option) => option.hint)) {
    return null;
  }
  return (
    <ul>
      {field.options.map((option) =>
        option.hint ? (
          <li>
            <strong>{option.label}:</strong> {option.hint}
          </li>
        ) : null,
      )}
    </ul>
  );
};

const publicLinkHint = (field: Field, value: string): JSX.Element | null => {
  if (!("publicLinkPath" in field) || !field.publicLinkPath || !value) {
    return null;
  }
  const path = field.publicLinkPath(value);
  return (
    <small class="public-link">
      {t("common.public_link")}:{" "}
      <a href={path} rel="noopener" target="_blank">
        {path}
      </a>
    </small>
  );
};

export const renderField = (field: Field, value: string = ""): string => {
  const label = (
    <>
      {field.label}
      {field.labelSuffixHtml && <Raw html={field.labelSuffixHtml} />}
      <RequiredMark required={field.required} />
    </>
  );
  const hint = field.hint ? <small>{field.hint}</small> : null;
  const hints = (
    <>
      {!field.hintFirst && hint}
      {field.hintHtml && (
        <small>
          <Raw html={field.hintHtml} />
        </small>
      )}
      {publicLinkHint(field, value)}
    </>
  );
  // A checkbox group is one fieldset: its legend names the field, and the
  // options sit in a .checkboxes row beneath it. Nesting it inside a <label>
  // puts one label inside another, which HTML forbids.
  if (field.type === "checkbox-group") {
    return (
      (field.beforeHtml ?? "") +
      String(
        <>
          <fieldset>
            {field.label === "" ? null : <legend>{label}</legend>}
            {renderFieldInput(field, value)}
            {hints}
          </fieldset>
          {selectOptionHints(field)}
        </>,
      )
    );
  }
  return (
    (field.beforeHtml ?? "") +
    String(
      <>
        <label>
          {label}
          {field.hintFirst && hint}
          {renderFieldInput(field, value)}
          {hints}
        </label>
        {selectOptionHints(field)}
      </>,
    )
  );
};

const resolveFieldValue = (
  field: Field,
  explicit: string | number | null | undefined,
): string => {
  if (isNotNullish(explicit) && explicit !== "") return String(explicit);
  const saved = getSavedFieldValue(field);
  if (saved !== "") return saved;
  // The caller gave no value, so the box draws its default. A blank explicit
  // value is no value: it must not hide the default the page promises.
  return String(field.defaultValue ?? "");
};

export const renderFields = (
  fields: readonly Field[],
  values: FieldValues = {},
): string =>
  pipe(
    map((field: Field) =>
      renderField(field, resolveFieldValue(field, values[field.name])),
    ),
    joinStrings,
  )(fields.filter((field) => field.visible !== false));
