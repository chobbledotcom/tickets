// effects: pure
import { t } from "#i18n";
import { ADDRESS_LOOKUP_PROVIDER_META } from "#shared/address-lookup/meta.ts";
import type { AddressLookupSetting } from "#shared/address-lookup/types.ts";
import {
  type ChoiceOptions,
  type Field,
  requireChoiceOptions,
} from "#shared/forms/field.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { CHOBBLE_TICKETS_COPY } from "#shared/promotion.ts";
import { CREDENTIAL_FORM_DEFINITIONS } from "#shared/settings/credential-forms.ts";
import { definition } from "#shared/settings/definition.ts";
import type { SettingsEndpointName } from "#shared/settings/endpoints.ts";
import {
  CUSTOM_SETTINGS_FIELDS,
  settingsFieldAttributes,
} from "#shared/settings/fields.ts";
import type {
  SettingsFormConfig,
  SingleSettingsFormConfig,
} from "#shared/settings/form-schema.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import {
  choiceOrDefault,
  choiceValues,
  type SettingChoice,
} from "#shared/settings/values.ts";
import { configurableTableLayouts } from "#shared/tables/configurable.ts";
import { formattingHint } from "#templates/components/formatting-hint.ts";

/** The "Available tags: …" note under a column-order field, listing every
 *  Liquid tag the table understands. */
const availableTags = (layout: { keys: readonly string[] }): string =>
  `${t("settings.column_order.available")} ${layout.keys
    .map((key) => `{{${key}}}`)
    .join(", ")}`;

/** Picklist options: "none" uses translated copy, real providers show their
 *  brand. */
const addressLookupOptions = (): ChoiceOptions<AddressLookupSetting> => {
  const key = CONFIG_KEYS.ADDRESS_LOOKUP_PROVIDER;
  return requireChoiceOptions(
    key,
    choiceValues(key).map((value) => ({
      label:
        value === "none"
          ? t("address_lookup.settings.provider_none")
          : ADDRESS_LOOKUP_PROVIDER_META[value].label,
      value,
    })),
  );
};

/** A single-field form whose page state uses its endpoint name. */
const singleFieldForm = <
  const Name extends SettingsEndpointName,
  const Details extends Omit<
    SingleSettingsFormConfig,
    "kind" | "name" | "stateField"
  >,
>(
  name: Name,
  details: Details,
) => definition({ ...details, kind: "single", name, stateField: name });

const checkboxField = <const Name extends string>(
  name: Name,
  labelKey = "common.enabled",
  hintKey?: string,
) =>
  ({
    ...(hintKey === undefined ? {} : { hint: t(hintKey) }),
    label: t(labelKey),
    labelClass: "checkbox",
    name,
    type: "checkbox",
  }) as const;

const strictChoice = (invalidKey: string) => {
  const message = t(invalidKey);
  return {
    invalidMessage: message,
    required: true as const,
    requiredMessage: message,
  };
};

const settingChoices =
  <Key extends Parameters<typeof choiceValues>[0]>(key: Key) =>
  (
    labelKeys: Record<SettingChoice<Key>, string>,
  ): ChoiceOptions<SettingChoice<Key>> =>
    requireChoiceOptions(
      key,
      choiceValues(key).map((value) => ({ label: t(labelKeys[value]), value })),
    );

const columnOrderForm = <
  const Name extends "attendeeColumnOrder" | "listingColumnOrder",
>(
  name: Name,
  layout: keyof typeof configurableTableLayouts,
  routeLabel: string,
) =>
  singleFieldForm(name, {
    copy: {
      descriptionHtml: true,
      descriptionKey: `settings.column_order.${layout}_desc`,
      footerText: () => availableTags(configurableTableLayouts[layout]),
      submitLabelKey: `settings.column_order.${layout}_submit`,
      titleKey: `settings.column_order.${layout}_title`,
    },
    field: () => {
      const placeholder = configurableTableLayouts[layout].defaultTemplate;
      return {
        autocomplete: "off",
        defaultValue: placeholder,
        label: t("settings.column_order.label"),
        name: "columnOrder",
        placeholder,
        type: "text" as const,
      };
    },
    routeLabel,
  });

export const TAX_RATE_INPUT_PATTERN = "[0-9]+([.][0-9]{1,2})?";

/* jscpd:ignore-start -- static settings form schema table, not code */
export const SETTINGS_FORM_DEFINITIONS = [
  definition({
    copy: {
      descriptionKey: "settings.tax_hint",
      submitLabelKey: "settings.save_tax",
      titleKey: "settings.tax",
    },
    fields: () =>
      [
        {
          ...strictChoice("settings.tax_invalid"),
          label: "",
          name: "taxMode",
          options: [
            { label: t("settings.tax_none"), value: "none" },
            { label: t("settings.tax_add"), value: "add_to_total" },
            {
              label: t("settings.tax_included"),
              value: "calculate_from_total",
            },
          ],
          type: "radio",
        },
        {
          autocomplete: "off",
          inputmode: "decimal",
          label: t("settings.tax_rate"),
          name: "taxRate",
          pattern: TAX_RATE_INPUT_PATTERN,
          raw: true,
          type: "text",
        },
        { label: "", name: "expectedTax", type: "hidden" },
      ] as const,
    kind: "fields",
    name: "tax",
    routeLabel: "Tax",
  }),
  singleFieldForm("businessEmail", {
    copy: {
      descriptionKey: "settings.business_email_hint",
      submitLabelKey: "settings.save_business_email",
      titleKey: "settings.business_email",
    },
    field: () => ({
      autocomplete: "off",
      label: t("settings.business_email"),
      name: "businessEmail",
      placeholder: t("settings.business_email_placeholder"),
      type: "email" as const,
    }),
    routeLabel: "Business email",
  }),
  definition({
    copy: {
      descriptionKey: "settings.theme_hint",
      submitLabelKey: "settings.save_theme",
      titleKey: "settings.theme",
    },
    fields: () =>
      [
        {
          ...strictChoice("error.invalid_theme"),
          label: "",
          name: "theme",
          options: settingChoices(CONFIG_KEYS.THEME)({
            dark: "settings.theme_dark",
            light: "settings.theme_light",
          }),
          type: "radio",
        },
        checkboxField(
          "underlineLinks",
          "settings.underline_links",
          "settings.underline_links_hint",
        ),
      ] as const,
    kind: "fields",
    name: "theme",
    routeLabel: "Site theme",
  }),
  definition({
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.calendar_feeds_hint",
      submitLabelKey: "settings.save_calendar_feeds",
      titleKey: "settings.calendar_feeds",
    },
    fields: () =>
      [
        {
          label: t("settings.calendar_feeds_enabled"),
          name: "calendarFeedsEnabled",
          type: "checkbox",
        },
        {
          label: t("settings.calendar_feeds_group_by"),
          name: "calendarFeedsGroupBy",
          options: settingChoices(CONFIG_KEYS.CALENDAR_FEEDS_GROUP_BY)({
            attendees: "settings.calendar_feeds_group_by_attendees",
            listings: "settings.calendar_feeds_group_by_listings",
          }),
          parse: choiceOrDefault(CONFIG_KEYS.CALENDAR_FEEDS_GROUP_BY),
          type: "select",
          validate: (value: string) =>
            choiceValues(CONFIG_KEYS.CALENDAR_FEEDS_GROUP_BY).some(
              (choice) => choice === value,
            )
              ? null
              : t("settings.calendar_feeds_group_by_invalid"),
        },
      ] as const,
    kind: "fields",
    name: "calendarFeeds",
    routeLabel: "Calendar feeds",
  }),
  definition({
    copy: {
      descriptionKey: "settings.terms_hint",
      submitLabelKey: "settings.save_terms",
      titleKey: "settings.terms",
    },
    field: () => ({
      hintHtml: formattingHint(),
      label: t("settings.terms"),
      markdown: true,
      name: "termsAndConditions",
      placeholder: t("settings.terms_placeholder"),
      type: "textarea" as const,
    }),
    kind: "single",
    name: "terms",
    routeLabel: "Terms",
    stateField: "termsAndConditions",
  }),
  singleFieldForm("siteFooter", {
    copy: {
      descriptionKey: "settings.site_footer_hint",
      submitLabelKey: "settings.save_site_footer",
      titleKey: "settings.site_footer",
    },
    field: () => ({
      hintHtml: formattingHint(),
      label: t("settings.site_footer"),
      markdown: true,
      name: "siteFooter",
      type: "textarea" as const,
    }),
    routeLabel: "Site footer",
  }),
  definition({
    copy: {
      descriptionHtml: "block",
      descriptionKey: "settings.promote_chobble_tickets_hint",
      params: CHOBBLE_TICKETS_COPY,
      submitLabelKey: "common.save",
      titleKey: "settings.promote_chobble_tickets",
    },
    fields: () =>
      [
        checkboxField("chobbleCreditOnSite", "settings.chobble_credit_on_site"),
        checkboxField(
          "chobbleCreditInEmails",
          "settings.chobble_credit_in_emails",
        ),
      ] as const,
    fieldsClass: "checkboxes",
    kind: "fields",
    name: "promoteChobbleTickets",
    routeLabel: "Promote Chobble Tickets",
  }),
  singleFieldForm("embedHosts", {
    copy: {
      descriptionKey: "settings.embed_hosts_hint",
      footerKey: "settings.embed_hosts_wildcard_hint",
      submitLabelKey: "settings.save_embed_hosts",
      titleKey: "settings.embed_hosts",
    },
    field: () => ({
      autocomplete: "off",
      label: t("settings.embed_hosts_label"),
      name: "embedHosts",
      placeholder: t("settings.embed_hosts_placeholder"),
      type: "text" as const,
    }),
    routeLabel: "Embed host restrictions",
  }),
  singleFieldForm("bookingFee", {
    copy: {
      descriptionKey: "settings.booking_fee_hint",
      submitLabelKey: "settings.save_booking_fee",
      titleKey: "settings.booking_fee",
    },
    field: () => ({
      autocomplete: "off",
      label: t("settings.booking_fee_label"),
      max: 10,
      min: 0,
      name: "bookingFee",
      required: true as const,
      requiredMessage: t("error.booking_fee_range"),
      step: "0.1",
      type: "number" as const,
    }),
    routeLabel: "Order fee",
  }),
  columnOrderForm("listingColumnOrder", "listing", "Listing column order"),
  columnOrderForm("attendeeColumnOrder", "attendee", "Attendee column order"),
  singleFieldForm("customCss", {
    copy: {
      descriptionKey: "settings.advanced.custom_css_hint",
      submitLabelKey: "settings.advanced.save_custom_css",
      titleKey: "settings.advanced.custom_css",
    },
    field: () => ({
      label: t("settings.advanced.custom_css_label"),
      name: "customCss",
      placeholder: t("settings.advanced.custom_css_placeholder"),
      type: "textarea" as const,
    }),
    routeLabel: "Custom CSS",
  }),
  singleFieldForm("showPublicApi", {
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.advanced.public_api_hint",
      titleKey: "settings.advanced.public_api",
    },
    field: () => checkboxField("showPublicApi"),
    routeLabel: "Public API",
  }),
  definition({
    copy: {
      descriptionHtml: "block",
      descriptionKey: "address_lookup.settings.description",
      submitLabelKey: "address_lookup.settings.save",
      titleKey: "address_lookup.settings.title",
    },
    fields: () =>
      [
        {
          ...strictChoice("address_lookup.settings.provider_invalid"),
          label: t("address_lookup.settings.provider"),
          name: "addressLookupProvider",
          options: addressLookupOptions(),
          type: "select",
        },
        {
          autocomplete: "off",
          configuredStateField: "addressLookupApiKeyConfigured",
          label: t("address_lookup.settings.api_key"),
          maxlength: MAX_INPUT_LENGTH,
          name: "addressLookupApiKey",
          placeholder: t("address_lookup.settings.api_key_placeholder"),
          secret: true,
          type: "password",
        },
      ] as const,
    kind: "fields",
    name: "addressLookup",
    routeLabel: "Address lookup settings",
  }),
  definition({
    copy: {
      descriptionKey: "settings.advanced.external_order_hint",
      titleKey: "settings.advanced.external_order",
    },
    field: () => checkboxField("externalOrderEnabled"),
    kind: "single",
    name: "externalOrder",
    routeLabel: "External order buttons",
    stateField: "externalOrderEnabled",
  }),
  definition({
    copy: {
      descriptionKey: "settings.warehouse_hint",
      submitLabelKey: "common.save",
      titleKey: "settings.warehouse",
    },
    fields: () =>
      [
        checkboxField(
          "warehouseReservedReady",
          "settings.warehouse_reserved_ready",
          "settings.warehouse_reserved_ready_hint",
        ),
      ] as const,
    fieldsClass: "checkboxes",
    kind: "fields",
    name: "warehouse",
    routeLabel: "Warehouse settings",
  }),
  ...CREDENTIAL_FORM_DEFINITIONS,
] as const satisfies readonly SettingsFormConfig[];
/* jscpd:ignore-end */

type SettingsFormDefinition = (typeof SETTINGS_FORM_DEFINITIONS)[number];
export type SettingsFormName = SettingsFormDefinition["name"];

type SettingFormFor<Name extends SettingsFormName> = Extract<
  SettingsFormDefinition,
  { name: Name }
>;

type SettingsFormsByName = {
  readonly [Name in SettingsFormName]: SettingFormFor<Name>;
};

export const SETTINGS_FORMS = Object.fromEntries(
  SETTINGS_FORM_DEFINITIONS.map((definition) => [definition.name, definition]),
) as SettingsFormsByName;

/** Is this endpoint one of the forms that the table above declares? */
const isSettingsFormName = (
  name: SettingsEndpointName,
): name is SettingsFormName => Object.hasOwn(SETTINGS_FORMS, name);

/** The fields that an endpoint's POST checks and its form renders. The
 *  contract also covers forms with custom page layouts. An endpoint that
 *  carries no form fields, such as a test button, has none. */
export const settingsFormFields = (
  name: SettingsEndpointName,
): readonly Field[] => {
  const custom = CUSTOM_SETTINGS_FIELDS[name];
  if (custom) return custom();
  if (!isSettingsFormName(name)) return [];
  const form = SETTINGS_FORMS[name];
  return form.kind === "single" ? [form.field()] : form.fields();
};

export const settingsFormFieldAttributes = (
  endpoint: SettingsEndpointName,
  name: string,
): ReturnType<typeof settingsFieldAttributes> =>
  settingsFieldAttributes(settingsFormFields(endpoint), name);
