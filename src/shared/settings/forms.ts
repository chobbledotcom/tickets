// effects: pure
import { t } from "#i18n";
import { ADDRESS_LOOKUP_PROVIDER_META } from "#shared/address-lookup/meta.ts";
import {
  ADDRESS_LOOKUP_SETTINGS,
  type AddressLookupSetting,
} from "#shared/address-lookup/types.ts";
import type { Field } from "#shared/forms/field.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { CHOBBLE_TICKETS_COPY } from "#shared/promotion.ts";
import { CREDENTIAL_FORM_DEFINITIONS } from "#shared/settings/credential-forms.ts";
import { definition } from "#shared/settings/definition.ts";
import { settingsDefinitionFields } from "#shared/settings/definition-fields.ts";
import type { SettingsEndpointName } from "#shared/settings/endpoints.ts";
import {
  CUSTOM_SETTINGS_FIELDS,
  settingsFieldAttributes,
} from "#shared/settings/fields.ts";
import type { SettingsFormConfig } from "#shared/settings/form-schema.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { choiceSettingOptions } from "#shared/settings/values.ts";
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
    : ADDRESS_LOOKUP_PROVIDER_META[provider].label;

/** A form whose field and page state use its endpoint name. */
const singleFieldForm = <
  const Name extends SettingsEndpointName,
  const Details extends { kind: Exclude<SettingsFormConfig["kind"], "fields"> },
>(
  name: Name,
  details: Details,
) => definition({ ...details, fieldName: name, name, stateField: name });

/* jscpd:ignore-start -- static settings form schema table, not code */
export const SETTINGS_FORM_DEFINITIONS = [
  definition({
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
    kind: "fields",
    name: "tax",
    routeLabel: "Tax",
  }),
  singleFieldForm("businessEmail", {
    copy: {
      descriptionKey: "settings.business_email_hint",
      labelKey: "settings.business_email",
      placeholderKey: "settings.business_email_placeholder",
      submitLabelKey: "settings.save_business_email",
      titleKey: "settings.business_email",
    },
    inputType: "email",
    kind: "text",
    routeLabel: "Business email",
  }),
  definition({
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
        options: choiceSettingOptions(CONFIG_KEYS.THEME, {
          dark: "settings.theme_dark",
          light: "settings.theme_light",
        }),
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
    kind: "fields",
    name: "theme",
    routeLabel: "Site theme",
  }),
  definition({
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
        options: choiceSettingOptions(CONFIG_KEYS.DASHBOARD_TYPE, {
          groups: "settings.dashboard_type_groups",
          listings: "settings.dashboard_type_listings",
        }),
        stateField: "dashboardType",
      },
    ],
    kind: "fields",
    name: "dashboardType",
    routeLabel: "Dashboard type",
  }),
  definition({
    copy: {
      descriptionKey: "settings.public_listings_mode_hint",
      submitLabelKey: "settings.save_public_listings_mode",
      titleKey: "settings.public_listings_mode",
    },
    fields: [
      {
        fieldName: "publicListingsMode",
        illustrations: {
          categories: "categories",
          default: "listings",
          submenu: "submenu",
        },
        invalidKey: "error.invalid_public_listings_mode",
        kind: "radios",
        options: choiceSettingOptions(CONFIG_KEYS.PUBLIC_LISTINGS_MODE, {
          categories: "settings.public_listings_mode_categories",
          default: "settings.public_listings_mode_default",
          submenu: "settings.public_listings_mode_submenu",
        }),
        stateField: "publicListingsMode",
      },
    ],
    kind: "fields",
    name: "publicListingsMode",
    routeLabel: "Category menu links",
  }),
  definition({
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
        options: choiceSettingOptions(CONFIG_KEYS.CALENDAR_FEEDS_GROUP_BY, {
          attendees: "settings.calendar_feeds_group_by_attendees",
          listings: "settings.calendar_feeds_group_by_listings",
        }),
        stateField: "calendarFeedsGroupBy",
      },
    ],
    kind: "fields",
    name: "calendarFeeds",
    routeLabel: "Calendar feeds",
  }),
  definition({
    copy: {
      descriptionKey: "settings.terms_hint",
      labelHint: "formatting",
      labelKey: "settings.terms",
      placeholderKey: "settings.terms_placeholder",
      submitLabelKey: "settings.save_terms",
      titleKey: "settings.terms",
    },
    fieldName: "termsAndConditions",
    kind: "textarea",
    markdownPreview: true,
    name: "terms",
    routeLabel: "Terms and conditions",
    stateField: "termsAndConditions",
  }),
  singleFieldForm("siteFooter", {
    copy: {
      descriptionKey: "settings.site_footer_hint",
      labelHint: "formatting",
      labelKey: "settings.site_footer",
      submitLabelKey: "settings.save_site_footer",
      titleKey: "settings.site_footer",
    },
    kind: "textarea",
    markdownPreview: true,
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
    fields: [
      {
        fieldName: "chobbleCreditOnSite",
        kind: "checkbox",
        labelClass: "checkbox",
        labelKey: "settings.chobble_credit_on_site",
        stateField: "chobbleCreditOnSite",
      },
      {
        fieldName: "chobbleCreditInEmails",
        kind: "checkbox",
        labelClass: "checkbox",
        labelKey: "settings.chobble_credit_in_emails",
        stateField: "chobbleCreditInEmails",
      },
    ],
    fieldsClass: "checkboxes",
    kind: "fields",
    name: "promoteChobbleTickets",
    routeLabel: "Promote Chobble Tickets",
  }),
  singleFieldForm("embedHosts", {
    copy: {
      descriptionKey: "settings.embed_hosts_hint",
      footerKey: "settings.embed_hosts_wildcard_hint",
      labelKey: "settings.embed_hosts_label",
      placeholderKey: "settings.embed_hosts_placeholder",
      submitLabelKey: "settings.save_embed_hosts",
      titleKey: "settings.embed_hosts",
    },
    inputType: "text",
    kind: "text",
    routeLabel: "Embed host restrictions",
  }),
  singleFieldForm("bookingFee", {
    copy: {
      descriptionKey: "settings.booking_fee_hint",
      labelKey: "settings.booking_fee_label",
      submitLabelKey: "settings.save_booking_fee",
      titleKey: "settings.booking_fee",
    },
    inputType: "number",
    kind: "text",
    max: 10,
    min: 0,
    required: true,
    routeLabel: "Order fee",
    step: "0.1",
  }),
  definition({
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
    inputType: "text",
    kind: "text",
    name: "listingColumnOrder",
    routeLabel: "Listing column order",
    stateField: "listingColumnOrder",
    valueFallback: "placeholder",
  }),
  definition({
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
    inputType: "text",
    kind: "text",
    name: "attendeeColumnOrder",
    routeLabel: "Attendee column order",
    stateField: "attendeeColumnOrder",
    valueFallback: "placeholder",
  }),
  singleFieldForm("customCss", {
    copy: {
      descriptionKey: "settings.advanced.custom_css_hint",
      labelKey: "settings.advanced.custom_css_label",
      placeholderKey: "settings.advanced.custom_css_placeholder",
      submitLabelKey: "settings.advanced.save_custom_css",
      titleKey: "settings.advanced.custom_css",
    },
    kind: "textarea",
    routeLabel: "Custom CSS",
  }),
  singleFieldForm("showPublicApi", {
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.advanced.public_api_hint",
      titleKey: "settings.advanced.public_api",
    },
    kind: "boolean",
    routeLabel: "Public API",
  }),
  definition({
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
    kind: "fields",
    name: "addressLookup",
    routeLabel: "Address lookup settings",
  }),
  definition({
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
        options: choiceSettingOptions(CONFIG_KEYS.LISTING_MODE, {
          image: "settings.advanced.listing_mode_image",
          text: "settings.advanced.listing_mode_text",
        }),
        stateField: "listingMode",
      },
    ],
    kind: "fields",
    name: "listingMode",
    routeLabel: "Listing mode",
  }),
  definition({
    copy: {
      descriptionKey: "settings.advanced.external_order_hint",
      titleKey: "settings.advanced.external_order",
    },
    fieldName: "externalOrderEnabled",
    kind: "boolean",
    name: "externalOrder",
    routeLabel: "External order buttons",
    stateField: "externalOrderEnabled",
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
  return isSettingsFormName(name)
    ? settingsDefinitionFields(SETTINGS_FORMS[name])
    : [];
};

export const settingsFormFieldAttributes = (
  endpoint: SettingsEndpointName,
  name: string,
): ReturnType<typeof settingsFieldAttributes> =>
  settingsFieldAttributes(settingsFormFields(endpoint), name);
