// effects: pure
/**
 * Group form fields — create (no slug, auto-generated) and edit (slug added
 * after the name). The field facts come from GROUP_FIELDS. This module adds
 * the form order and the box texts.
 */

import { mapValues } from "@std/collections/map-values";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { REPLACEMENT_FIELDS } from "#shared/bulk-replace.ts";
import { columnName } from "#shared/column-names.ts";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import { type Field, requiredTextField } from "#shared/forms/field.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { GROUP_FIELDS } from "#shared/records/group-fields.ts";
import type { FormField } from "#shared/rest/field-specs.ts";
import { sluggedFieldsForms } from "#templates/fields/record-fields.ts";
import {
  validateDate,
  validateDescription,
} from "#templates/fields/validators.ts";

/** The group fields by key. The list is static, so every key is present. */
const GROUP_BY_KEY: ReadonlyMap<string, (typeof GROUP_FIELDS)[number]> =
  new Map(GROUP_FIELDS.map((field) => [field.key, field]));

/** One field of the group list, preserving its literal key and kind. */
const groupField = <const K extends (typeof GROUP_FIELDS)[number]["key"]>(
  key: K,
): Extract<(typeof GROUP_FIELDS)[number], { readonly key: K }> =>
  requiredMapValue(GROUP_BY_KEY, key) as Extract<
    (typeof GROUP_FIELDS)[number],
    { readonly key: K }
  >;

/** The catalog keys of the group form. */
/* jscpd:ignore-start -- static data, not code */
const GROUP_COPY = {
  descriptionHint: "fields.group.description_hint",
  descriptionPlaceholder: "fields.listing.description_placeholder",
  descriptionText: "fields.listing.description",
  hidden: "fields.listing.hidden_group",
  hiddenHint: "fields.listing.hidden_hint_group",
  hiddenLabel: "fields.listing.hidden_label",
  maxAttendees: "fields.group.max_attendees",
  maxAttendeesHint: "fields.group.max_attendees_hint",
  name: "fields.group.name",
  namePlaceholder: "fields.group.name_placeholder",
  terms: "fields.group.terms",
  termsHint: "fields.group.terms_hint",
} as const;
/* jscpd:ignore-end */

/** One group toggle field with its catalog copy keys. */
const toggleField = <
  const K extends Extract<
    (typeof GROUP_FIELDS)[number],
    { readonly kind: "switch" }
  >["key"],
>(
  name: K,
) => {
  const key = columnName(name);
  return {
    ...groupField(name),
    hint: `fields.group.${key}_hint`,
    label: `fields.group.${key}`,
    optionLabel: `fields.group.${key}_label`,
  };
};

/** The refusal of text past the terms cap. */
const validateTerms = (value: string): string | null =>
  value.length > MAX_TEXTAREA_LENGTH
    ? t("fields.validation.terms_max", { max: MAX_TEXTAREA_LENGTH })
    : null;

/** The group form fields, in display order. */
const GROUP_FORM_FIELDS = [
  {
    ...groupField("name"),
    label: GROUP_COPY.name,
    placeholder: GROUP_COPY.namePlaceholder,
    required: true,
  },
  {
    ...groupField("description"),
    formattingHelp: true,
    hint: GROUP_COPY.descriptionHint,
    hintFirst: true,
    label: GROUP_COPY.descriptionText,
    maxLength: MAX_TEXTAREA_LENGTH,
    placeholder: GROUP_COPY.descriptionPlaceholder,
    required: false,
    validate: validateDescription,
  },
  {
    ...groupField("maxAttendees"),
    hint: GROUP_COPY.maxAttendeesHint,
    label: GROUP_COPY.maxAttendees,
    required: true,
  },
  {
    ...groupField("termsAndConditions"),
    formattingHelp: true,
    hint: GROUP_COPY.termsHint,
    label: GROUP_COPY.terms,
    maxLength: MAX_TEXTAREA_LENGTH,
    required: false,
    validate: validateTerms,
  },
  {
    ...groupField("hidden"),
    hint: GROUP_COPY.hiddenHint,
    label: GROUP_COPY.hiddenLabel,
    legendLabel: GROUP_COPY.hidden,
  },
  toggleField("isPackage"),
  toggleField("hidePackageListings"),
  toggleField("scanChecksInAllListings"),
  toggleField("showHiddenListings"),
] as const satisfies readonly [FormField, ...FormField[]];

export const groupForms = sluggedFieldsForms(GROUP_FORM_FIELDS);

const REPLACEMENT_RULES = {
  date: { dateMax: "9999-12-31", type: "date", validate: validateDate },
  text: { raw: true, type: "text" },
} as const;

const getDuplicateGroupFields = () => {
  const replacements = mapValues(REPLACEMENT_FIELDS, (field, name) => ({
    ...REPLACEMENT_RULES[field.type],
    ...("placeholder" in field ? { placeholder: t(field.placeholder) } : {}),
    label: t(field.label),
    name,
  }));
  return [
    {
      ...requiredTextField(
        "newName",
        t("group_actions.form_new_group_name"),
        t("group_actions.new_name_required"),
      ),
      autofocus: true,
    },
    ...Object.values(replacements),
  ] as const satisfies readonly Field[];
};

/** Group duplication form: new group name plus optional find/replace inputs. */
export const getDuplicateGroupForm = defineFieldsForm(getDuplicateGroupFields);
