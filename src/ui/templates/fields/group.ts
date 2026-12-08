// effects: pure
/**
 * Group form fields — create (no slug, auto-generated) and edit (slug added
 * after the name). The field facts come from GROUP_FIELDS. This module adds
 * the form order and the box texts.
 */

import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { columnName } from "#shared/column-names.ts";
import type { FormValues } from "#shared/forms/definition.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { GROUP_FIELDS } from "#shared/records/group-fields.ts";
import { firstOf } from "#shared/required-value.ts";
import type { FieldSpec, FormField } from "#shared/rest/field-specs.ts";
import { formattingHint } from "#templates/components/formatting-hint.ts";
import {
  fieldsFormFrom,
  fieldsToBoxes,
} from "#templates/fields/record-fields.ts";
import {
  getSlugField,
  validateDescription,
} from "#templates/fields/validators.ts";

/** The group fields by key. The list is static, so every key is present. */
const GROUP_BY_KEY: ReadonlyMap<string, FieldSpec> = new Map(
  GROUP_FIELDS.map((field) => [field.key, field]),
);

/** One field of the group list. */
const groupField = (key: string): FieldSpec =>
  requiredMapValue(GROUP_BY_KEY, key);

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

/** The catalog keys of one group toggle. */
const toggleCopy = (name: string) => {
  const key = columnName(name);
  return {
    hint: `fields.group.${key}_hint`,
    label: `fields.group.${key}`,
    optionLabel: `fields.group.${key}_label`,
  };
};

/** The group toggles, in display order. */
const GROUP_TOGGLE_NAMES = [
  "isPackage",
  "hidePackageListings",
  "scanChecksInAllListings",
  "showHiddenListings",
] as const;

/** The refusal of text past the terms cap. */
const validateTerms = (value: string): string | null =>
  value.length > MAX_TEXTAREA_LENGTH
    ? t("fields.validation.terms_max", { max: MAX_TEXTAREA_LENGTH })
    : null;

/** The group form fields, in display order. */
const groupFormFields = (): FormField[] => {
  const formatting = formattingHint();
  return [
    {
      ...groupField("name"),
      label: GROUP_COPY.name,
      placeholder: GROUP_COPY.namePlaceholder,
      required: true,
    },
    {
      ...groupField("description"),
      hint: GROUP_COPY.descriptionHint,
      hintFirst: true,
      hintHtml: formatting,
      label: GROUP_COPY.descriptionText,
      max: MAX_TEXTAREA_LENGTH,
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
      hint: GROUP_COPY.termsHint,
      hintHtml: formatting,
      label: GROUP_COPY.terms,
      max: MAX_TEXTAREA_LENGTH,
      required: false,
      validate: validateTerms,
    },
    {
      ...groupField("hidden"),
      hint: GROUP_COPY.hiddenHint,
      legendLabel: GROUP_COPY.hidden,
      optionLabel: GROUP_COPY.hiddenLabel,
    },
    ...GROUP_TOGGLE_NAMES.map((name) => ({
      ...groupField(name),
      ...toggleCopy(name),
    })),
  ] as FormField[];
};

const groupCreateFields = () => fieldsToBoxes(groupFormFields());

export const getGroupCreateForm = fieldsFormFrom(groupCreateFields);

/** The edit form: the create form with the slug after the name. */
const groupEditFields = () => {
  const [name, ...remaining] = firstOf(
    groupCreateFields(),
    "The group form has no name field",
  );
  return [name, getSlugField(), ...remaining] as const;
};

export const getGroupForm = fieldsFormFrom(groupEditFields);

export type GroupCreateFormValues = FormValues<
  ReturnType<typeof getGroupCreateForm>
>;
export type GroupFormValues = FormValues<ReturnType<typeof getGroupForm>>;
