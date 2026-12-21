// effects: pure
import { t } from "#i18n";
import { ADDRESS_LOOKUP_PROVIDER_META } from "#shared/address-lookup/meta.ts";
import {
  ADDRESS_LOOKUP_SETTINGS,
  type AddressLookupSetting,
} from "#shared/address-lookup/types.ts";
import {
  type ChoiceOptions,
  type Field,
  requireChoiceOptions,
} from "#shared/forms/field.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { CHOBBLE_TICKETS_COPY } from "#shared/promotion.ts";
import { CREDENTIAL_FORM_DEFINITIONS } from "#shared/settings/credential-forms.ts";
import type { SettingsEndpointName } from "#shared/settings/endpoints.ts";
import {
  CUSTOM_SETTINGS_FIELDS,
  settingsFieldAttributes,
} from "#shared/settings/fields.ts";
import type { SettingsFormConfig } from "#shared/settings/form-schema.ts";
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
  const [, ...providers] = ADDRESS_LOOKUP_SETTINGS;
  return [
    { label: t("address_lookup.settings.provider_none"), value: "none" },
    ...providers.map((provider) => ({
      label: ADDRESS_LOOKUP_PROVIDER_META[provider].label,
      value: provider,
    })),
  ];
};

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
  ({
    copy: {
      descriptionHtml: true,
      descriptionKey: `settings.column_order.${layout}_desc`,
      footerText: () => availableTags(configurableTableLayouts[layout]),
      submitLabelKey: `settings.column_order.${layout}_submit`,
      titleKey: `settings.column_order.${layout}_title`,
    },
    fields: () => {
      const placeholder = configurableTableLayouts[layout].defaultTemplate;
      return [
        {
          autocomplete: "off",
          defaultValue: placeholder,
          label: t("settings.column_order.label"),
          name: "columnOrder",
          placeholder,
          stateField: name,
          type: "text",
        },
      ] as const;
    },
    name,
    routeLabel,
  }) as const;

/* jscpd:ignore-start -- static settings form schema table, not code */
export const SETTINGS_FORM_DEFINITIONS = [
  {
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
          pattern: "[0-9]+([.][0-9]{1,2})?",
          raw: true,
          type: "text",
        },
        { label: "", name: "expectedTax", type: "hidden" },
      ] as const,
    name: "tax",
    routeLabel: "Tax",
  },
  {
    copy: {
      descriptionKey: "settings.business_email_hint",
      submitLabelKey: "settings.save_business_email",
      titleKey: "settings.business_email",
    },
    fields: () =>
      [
        {
          autocomplete: "off",
          label: t("settings.business_email"),
          name: "businessEmail",
          placeholder: t("settings.business_email_placeholder"),
          type: "email",
        },
      ] as const,
    name: "businessEmail",
    routeLabel: "Business email",
  },
  {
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
    name: "theme",
    routeLabel: "Site theme",
  },
  {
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
        },
      ] as const,
    name: "calendarFeeds",
    routeLabel: "Calendar feeds",
  },
  {
    copy: {
      descriptionKey: "settings.terms_hint",
      submitLabelKey: "settings.save_terms",
      titleKey: "settings.terms",
    },
    fields: () =>
      [
        {
          hintHtml: formattingHint(),
          label: t("settings.terms"),
          markdown: true,
          name: "termsAndConditions",
          placeholder: t("settings.terms_placeholder"),
          type: "textarea",
        },
      ] as const,
    name: "terms",
    routeLabel: "Terms",
  },
  {
    copy: {
      descriptionKey: "settings.site_footer_hint",
      submitLabelKey: "settings.save_site_footer",
      titleKey: "settings.site_footer",
    },
    fields: () =>
      [
        {
          hintHtml: formattingHint(),
          label: t("settings.site_footer"),
          markdown: true,
          name: "siteFooter",
          type: "textarea",
        },
      ] as const,
    name: "siteFooter",
    routeLabel: "Site footer",
  },
  {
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
    name: "promoteChobbleTickets",
    routeLabel: "Promote Chobble Tickets",
  },
  {
    copy: {
      descriptionKey: "settings.embed_hosts_hint",
      footerKey: "settings.embed_hosts_wildcard_hint",
      submitLabelKey: "settings.save_embed_hosts",
      titleKey: "settings.embed_hosts",
    },
    fields: () =>
      [
        {
          autocomplete: "off",
          label: t("settings.embed_hosts_label"),
          name: "embedHosts",
          placeholder: t("settings.embed_hosts_placeholder"),
          type: "text",
        },
      ] as const,
    name: "embedHosts",
    routeLabel: "Embed host restrictions",
  },
  {
    copy: {
      descriptionKey: "settings.booking_fee_hint",
      submitLabelKey: "settings.save_booking_fee",
      titleKey: "settings.booking_fee",
    },
    fields: () =>
      [
        {
          autocomplete: "off",
          label: t("settings.booking_fee_label"),
          max: 10,
          min: 0,
          name: "bookingFee",
          required: true,
          requiredMessage: t("error.booking_fee_range"),
          step: "0.1",
          type: "number",
        },
      ] as const,
    name: "bookingFee",
    routeLabel: "Order fee",
  },
  columnOrderForm("listingColumnOrder", "listing", "Listing column order"),
  columnOrderForm("attendeeColumnOrder", "attendee", "Attendee column order"),
  {
    copy: {
      descriptionKey: "settings.advanced.custom_css_hint",
      submitLabelKey: "settings.advanced.save_custom_css",
      titleKey: "settings.advanced.custom_css",
    },
    fields: () =>
      [
        {
          label: t("settings.advanced.custom_css_label"),
          name: "customCss",
          placeholder: t("settings.advanced.custom_css_placeholder"),
          type: "textarea",
        },
      ] as const,
    name: "customCss",
    routeLabel: "Custom CSS",
  },
  {
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.advanced.public_api_hint",
      titleKey: "settings.advanced.public_api",
    },
    fields: () => [checkboxField("showPublicApi")] as const,
    name: "showPublicApi",
    routeLabel: "Public API",
  },
  {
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
          label: t("address_lookup.settings.api_key"),
          maxlength: MAX_INPUT_LENGTH,
          name: "addressLookupApiKey",
          placeholder: t("address_lookup.settings.api_key_placeholder"),
          secret: true,
          stateField: "addressLookupApiKeyConfigured",
          type: "password",
        },
      ] as const,
    name: "addressLookup",
    routeLabel: "Address lookup settings",
  },
  {
    copy: {
      descriptionKey: "settings.advanced.external_order_hint",
      titleKey: "settings.advanced.external_order",
    },
    fields: () => [checkboxField("externalOrderEnabled")] as const,
    name: "externalOrder",
    routeLabel: "External order buttons",
  },
  {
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
    name: "warehouse",
    routeLabel: "Warehouse settings",
  },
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
  return isSettingsFormName(name) ? SETTINGS_FORMS[name].fields() : [];
};

export const settingsFormFieldAttributes = (
  endpoint: SettingsEndpointName,
  name: string,
): ReturnType<typeof settingsFieldAttributes> =>
  settingsFieldAttributes(settingsFormFields(endpoint), name);
