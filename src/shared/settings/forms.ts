import { t } from "#i18n";
import { ADDRESS_LOOKUP_PROVIDERS } from "#shared/address-lookup/providers.ts";
import {
  ADDRESS_LOOKUP_SETTINGS,
  type AddressLookupSetting,
} from "#shared/address-lookup/types.ts";
import type { Field } from "#shared/forms/field.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { definition } from "#shared/settings/definition.ts";
import {
  CUSTOM_SETTINGS_FIELDS,
  emailTemplateSettingsFields,
  settingsFieldAttributes,
} from "#shared/settings/fields.ts";
import type { SettingsFormConfig } from "#shared/settings/form-schema.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { configurableTableLayouts } from "#shared/tables/configurable.ts";

/** The "Available tags: …" note under a column-order field, listing every
 *  Liquid tag the table understands. */
const availableTags = (layout: { keys: readonly string[] }): string =>
  `${t("settings.column_order.available")} ${layout.keys
    .map((key) => `{{${key}}}`)
    .join(", ")}`;

/** Picklist label: "none" is translated copy, real providers show their
 *  brand. */
const addressProviderLabel = (provider: AddressLookupSetting): string =>
  provider === "none"
    ? t("address_lookup.settings.provider_none")
    : ADDRESS_LOOKUP_PROVIDERS[provider].label;

export const SETTINGS_FORM_DEFINITIONS = [
  definition({
    action: "/admin/settings/tax",
    copy: {
      descriptionKey: "settings.tax_hint",
      submitLabelKey: "settings.save_tax",
      titleKey: "settings.tax",
    },
    fields: [
      {
        fieldName: "taxMode",
        invalidKey: "settings.tax_invalid",
        kind: "radios",
        options: [
          { labelKey: "settings.tax_none", value: "none" },
          { labelKey: "settings.tax_add", value: "add_to_total" },
          { labelKey: "settings.tax_included", value: "calculate_from_total" },
        ],
        stateField: "taxMode",
      },
      {
        fieldName: "taxRate",
        kind: "numericText",
        labelKey: "settings.tax_rate",
        pattern: "[0-9]+([.][0-9]{1,2})?",
        stateField: "taxRate",
      },
      {
        fieldName: "expectedTax",
        kind: "hidden",
        stateField: "expectedTax",
      },
    ],
    formId: "settings-tax",
    kind: "fields",
    name: "tax",
    page: "main",
    routeLabel: "Tax",
  }),
  definition({
    action: "/admin/settings/business-email",
    copy: {
      descriptionKey: "settings.business_email_hint",
      labelKey: "settings.business_email",
      placeholderKey: "settings.business_email_placeholder",
      submitLabelKey: "settings.save_business_email",
      titleKey: "settings.business_email",
    },
    fieldName: "businessEmail",
    formId: "settings-business-email",
    inputType: "email",
    key: CONFIG_KEYS.BUSINESS_EMAIL,
    kind: "text",
    name: "businessEmail",
    page: "main",
    routeLabel: "Business email",
    stateField: "businessEmail",
  }),
  definition({
    action: "/admin/settings/theme",
    copy: {
      descriptionKey: "settings.theme_hint",
      submitLabelKey: "settings.save_theme",
      titleKey: "settings.theme",
    },
    fields: [
      {
        fieldName: "theme",
        invalidKey: "error.invalid_theme",
        kind: "radios",
        options: [
          { labelKey: "settings.theme_light", value: "light" },
          { labelKey: "settings.theme_dark", value: "dark" },
        ],
        stateField: "theme",
      },
      {
        fieldName: "underlineLinks",
        hintKey: "settings.underline_links_hint",
        kind: "checkbox",
        labelClass: "checkbox",
        labelKey: "settings.underline_links",
        stateField: "underlineLinks",
      },
    ],
    formId: "settings-theme",
    kind: "fields",
    name: "theme",
    page: "main",
    routeLabel: "Site theme",
  }),
  definition({
    action: "/admin/settings/dashboard-type",
    copy: {
      descriptionKey: "settings.dashboard_type_hint",
      submitLabelKey: "settings.save_dashboard_type",
      titleKey: "settings.dashboard_type",
    },
    fields: [
      {
        fieldName: "dashboardType",
        invalidKey: "error.invalid_dashboard_type",
        kind: "radios",
        options: [
          { labelKey: "settings.dashboard_type_listings", value: "listings" },
          { labelKey: "settings.dashboard_type_groups", value: "groups" },
        ],
        stateField: "dashboardType",
      },
    ],
    formId: "settings-dashboard-type",
    kind: "fields",
    name: "dashboardType",
    page: "main",
    routeLabel: "Dashboard type",
  }),
  definition({
    action: "/admin/settings/calendar-feeds",
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.calendar_feeds_hint",
      submitLabelKey: "settings.save_calendar_feeds",
      titleKey: "settings.calendar_feeds",
    },
    fields: [
      {
        fieldName: "calendarFeedsEnabled",
        kind: "checkbox",
        labelKey: "settings.calendar_feeds_enabled",
        stateField: "calendarFeedsEnabled",
      },
      {
        fieldName: "calendarFeedsGroupBy",
        kind: "select",
        labelFor: true,
        labelKey: "settings.calendar_feeds_group_by",
        options: [
          {
            labelKey: "settings.calendar_feeds_group_by_attendees",
            value: "attendees",
          },
          {
            labelKey: "settings.calendar_feeds_group_by_listings",
            value: "listings",
          },
        ],
        stateField: "calendarFeedsGroupBy",
      },
    ],
    formId: "settings-calendar-feeds",
    kind: "fields",
    name: "calendarFeeds",
    page: "main",
    routeLabel: "Calendar feeds",
  }),
  definition({
    action: "/admin/settings/terms",
    copy: {
      descriptionKey: "settings.terms_hint",
      labelHint: "formatting",
      labelKey: "settings.terms",
      placeholderKey: "settings.terms_placeholder",
      submitLabelKey: "settings.save_terms",
      titleKey: "settings.terms",
    },
    fieldName: "termsAndConditions",
    formId: "settings-terms",
    key: CONFIG_KEYS.TERMS_AND_CONDITIONS,
    kind: "textarea",
    markdownPreview: true,
    name: "terms",
    page: "main",
    routeLabel: "Terms and conditions",
    stateField: "termsAndConditions",
  }),
  definition({
    action: "/admin/settings/site-footer",
    copy: {
      descriptionKey: "settings.site_footer_hint",
      labelHint: "formatting",
      labelKey: "settings.site_footer",
      submitLabelKey: "settings.save_site_footer",
      titleKey: "settings.site_footer",
    },
    fieldName: "siteFooter",
    formId: "settings-site-footer",
    key: CONFIG_KEYS.SITE_FOOTER,
    kind: "textarea",
    markdownPreview: true,
    name: "siteFooter",
    page: "main",
    routeLabel: "Site footer",
    stateField: "siteFooter",
  }),
  definition({
    action: "/admin/settings/embed-hosts",
    copy: {
      descriptionKey: "settings.embed_hosts_hint",
      footerKey: "settings.embed_hosts_wildcard_hint",
      labelKey: "settings.embed_hosts_label",
      placeholderKey: "settings.embed_hosts_placeholder",
      submitLabelKey: "settings.save_embed_hosts",
      titleKey: "settings.embed_hosts",
    },
    fieldName: "embedHosts",
    formId: "settings-embed-hosts",
    inputType: "text",
    key: CONFIG_KEYS.EMBED_HOSTS,
    kind: "text",
    name: "embedHosts",
    page: "main",
    routeLabel: "Embed host restrictions",
    stateField: "embedHosts",
  }),
  definition({
    action: "/admin/settings/booking-fee",
    copy: {
      descriptionKey: "settings.booking_fee_hint",
      labelKey: "settings.booking_fee_label",
      submitLabelKey: "settings.save_booking_fee",
      titleKey: "settings.booking_fee",
    },
    fieldName: "bookingFee",
    formId: "settings-booking-fee",
    inputType: "number",
    key: CONFIG_KEYS.BOOKING_FEE,
    kind: "text",
    max: 10,
    min: 0,
    name: "bookingFee",
    page: "main",
    required: true,
    routeLabel: "Booking fee",
    stateField: "bookingFee",
    step: "0.1",
  }),
  definition({
    action: "/admin/settings/listing-column-order",
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.column_order.listing_desc",
      footerText: () => availableTags(configurableTableLayouts.listing),
      labelKey: "settings.column_order.label",
      placeholderText: () => configurableTableLayouts.listing.defaultTemplate,
      submitLabelKey: "settings.column_order.listing_submit",
      titleKey: "settings.column_order.listing_title",
    },
    fieldName: "columnOrder",
    formId: "settings-listing-column-order",
    inputType: "text",
    key: CONFIG_KEYS.LISTING_COLUMN_ORDER,
    kind: "text",
    name: "listingColumnOrder",
    page: "advanced",
    routeLabel: "Listing column order",
    stateField: "listingColumnOrder",
    valueFallback: "placeholder",
  }),
  definition({
    action: "/admin/settings/attendee-column-order",
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.column_order.attendee_desc",
      footerText: () => availableTags(configurableTableLayouts.attendee),
      labelKey: "settings.column_order.label",
      placeholderText: () => configurableTableLayouts.attendee.defaultTemplate,
      submitLabelKey: "settings.column_order.attendee_submit",
      titleKey: "settings.column_order.attendee_title",
    },
    fieldName: "columnOrder",
    formId: "settings-attendee-column-order",
    inputType: "text",
    key: CONFIG_KEYS.ATTENDEE_COLUMN_ORDER,
    kind: "text",
    name: "attendeeColumnOrder",
    page: "advanced",
    routeLabel: "Attendee column order",
    stateField: "attendeeColumnOrder",
    valueFallback: "placeholder",
  }),
  definition({
    action: "/admin/settings/custom-css",
    copy: {
      descriptionKey: "settings.advanced.custom_css_hint",
      labelKey: "settings.advanced.custom_css_label",
      placeholderKey: "settings.advanced.custom_css_placeholder",
      submitLabelKey: "settings.advanced.save_custom_css",
      titleKey: "settings.advanced.custom_css",
    },
    fieldName: "customCss",
    formId: "settings-custom-css",
    key: CONFIG_KEYS.CUSTOM_CSS,
    kind: "textarea",
    name: "customCss",
    page: "advanced",
    routeLabel: "Custom CSS",
    stateField: "customCss",
  }),
  definition({
    action: "/admin/settings/show-public-api",
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.advanced.public_api_hint",
      titleKey: "settings.advanced.public_api",
    },
    fieldName: "showPublicApi",
    formId: "settings-show-public-api",
    key: CONFIG_KEYS.SHOW_PUBLIC_API,
    kind: "boolean",
    name: "showPublicApi",
    page: "advanced",
    routeLabel: "Public API",
    stateField: "showPublicApi",
  }),
  definition({
    action: "/admin/settings/address-lookup",
    copy: {
      descriptionHtml: "block",
      descriptionKey: "address_lookup.settings.description",
      submitLabelKey: "address_lookup.settings.save",
      titleKey: "address_lookup.settings.title",
    },
    fields: [
      {
        fieldName: "addressLookupProvider",
        invalidKey: "address_lookup.settings.provider_invalid",
        kind: "select",
        labelKey: "address_lookup.settings.provider",
        options: () =>
          ADDRESS_LOOKUP_SETTINGS.map((provider) => ({
            label: addressProviderLabel(provider),
            value: provider,
          })),
        stateField: "addressLookupProvider",
      },
      {
        configuredStateField: "addressLookupApiKeyConfigured",
        fieldName: "addressLookupApiKey",
        kind: "secret",
        labelKey: "address_lookup.settings.api_key",
        maxlength: MAX_INPUT_LENGTH,
        placeholderKey: "address_lookup.settings.api_key_placeholder",
      },
    ],
    formId: "settings-address-lookup",
    kind: "fields",
    name: "addressLookup",
    page: "advanced",
    routeLabel: "Address lookup settings",
  }),
  definition({
    action: "/admin/settings/listing-mode",
    copy: {
      descriptionKey: "settings.advanced.listing_mode_hint",
      submitLabelKey: "settings.advanced.save_listing_mode",
      titleKey: "settings.advanced.listing_mode",
    },
    fields: [
      {
        fieldName: "listingMode",
        invalidKey: "error.invalid_listing_mode",
        kind: "radios",
        options: [
          { labelKey: "settings.advanced.listing_mode_text", value: "text" },
          { labelKey: "settings.advanced.listing_mode_image", value: "image" },
        ],
        stateField: "listingMode",
      },
    ],
    formId: "settings-listing-mode",
    kind: "fields",
    name: "listingMode",
    page: "advanced",
    routeLabel: "Listing mode",
  }),
  definition({
    action: "/admin/settings/external-order",
    copy: {
      descriptionKey: "settings.advanced.external_order_hint",
      titleKey: "settings.advanced.external_order",
    },
    fieldName: "externalOrderEnabled",
    formId: "settings-external-order",
    key: CONFIG_KEYS.EXTERNAL_ORDER_ENABLED,
    kind: "boolean",
    name: "externalOrder",
    page: "advanced",
    routeLabel: "External order buttons",
    stateField: "externalOrderEnabled",
  }),
] as const satisfies readonly SettingsFormConfig[];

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

/** The field contract also covers forms with custom page layouts. */
export const settingsFormFields = (formId: string): readonly Field[] => {
  if (formId.startsWith("settings-email-tpl-"))
    return emailTemplateSettingsFields();
  const custom = CUSTOM_SETTINGS_FIELDS[formId];
  if (custom) return custom();
  const definition: SettingsFormConfig | undefined =
    SETTINGS_FORM_DEFINITIONS.find((form) => form.formId === formId);
  return definition ? settingsDefinitionFields(definition) : [];
};

export const settingsDefinitionFields = (
  definition: SettingsFormConfig,
): readonly Field[] => {
  if (definition.kind === "boolean") return [];
  if (definition.kind === "fields") {
    return definition.fields.flatMap((field): Field[] =>
      field.kind === "secret"
        ? [
            {
              label: t(field.labelKey),
              maxlength: field.maxlength,
              name: field.fieldName,
              type: "password",
            },
          ]
        : [],
    );
  }
  const base = {
    label: t(definition.copy.labelKey),
    name: definition.fieldName,
  };
  if (definition.kind === "textarea") {
    return [{ ...base, type: "textarea" }];
  }
  return [
    {
      ...base,
      type: definition.inputType,
      // The declared bounds travel with the field so the POST guard and the
      // rendered input read one declaration.
      ...(definition.min !== undefined && { min: definition.min }),
      ...(definition.max !== undefined && { max: definition.max }),
    },
  ];
};

export const settingsFormFieldAttributes = (
  formId: string,
  name: string,
): ReturnType<typeof settingsFieldAttributes> =>
  settingsFieldAttributes(settingsFormFields(formId), name);
