/**
 * How each settings form stores its values. The keys are the form names in
 * `SETTINGS_FORM_DEFINITIONS`, so a new form fails to compile until it has a
 * saver here. The definition supplies the reads, the choice checks, and the
 * redirect (see `settings-form-handler.ts`).
 */

import { generatedUpdaters } from "#db/settings/accessors.ts";
import { updateBusinessEmail } from "#db/settings/business-email.ts";
import { settingsRead } from "#db/settings/read.ts";
import { settings } from "#db/settings.ts";
import { addressLookupSaver } from "#features/admin/settings/address-lookup.ts";
import { emailTemplateSaver } from "#features/admin/settings/email-templates.ts";
import {
  definitionHandler,
  type SettingsFormSaver,
  type SettingsFormValues,
} from "#features/admin/settings/form-handler.ts";
import { paymentProviderSaver } from "#features/admin/settings/general.ts";
import { logisticsRunSheetSaver } from "#features/admin/settings/logistics-run-sheet.ts";
import { smsGatewaySaver } from "#features/admin/settings/sms.ts";
import { saveTaxSettings } from "#features/admin/settings/tax.ts";
import {
  appleWalletSaver,
  googleWalletSaver,
} from "#features/admin/settings/wallets.ts";
import { t } from "#i18n";
import {
  FOOTER_DEMO_FIELDS,
  TERMS_DEMO_FIELDS,
} from "#shared/demo/overrides.ts";
import { parseEmbedHosts, validateEmbedHosts } from "#shared/embed-hosts.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import {
  SETTINGS_FORMS,
  type SettingsFormName,
} from "#shared/settings/forms.ts";
import { configurableTableLayouts } from "#shared/tables/configurable.ts";
import { isValidEmail } from "#shared/validation/email.ts";

type SettingsForms = typeof SETTINGS_FORMS;

type SettingsFormSavers = {
  readonly [Name in SettingsFormName]: SettingsFormSaver<
    SettingsFormValues<SettingsForms[Name]>
  >;
};

/** A settings save log line: the removed message when the value is empty,
 * the updated message otherwise. */
const removedOrUpdated =
  (removedKey: string, updatedKey: string) =>
  (value: string): string =>
    value === "" ? t(removedKey) : t(updatedKey);

/** The saver of the listing or attendee column-order form. */
const columnOrderSaver = (
  kind: keyof typeof configurableTableLayouts,
  update: (value: string) => Promise<void>,
  updatedKey: string,
): SettingsFormSaver<string> => {
  const layout = configurableTableLayouts[kind];
  return {
    log: () => t(updatedKey),
    save: update,
    validate: (value) =>
      layout.validate(value) === null
        ? null
        : t("settings.column_order.invalid", {
            columns: layout.keys.join(", "),
          }),
  };
};

type SettingWrites<Values> = {
  [K in keyof Values]: (value: Values[K]) => Promise<void>;
};

/** Each write updates the same settings snapshot. Keep them in form order. */
const saveInOrder =
  <Values>(writes: SettingWrites<Values>) =>
  <Key extends keyof Values>(...keys: Key[]) =>
  async (values: Pick<Values, Key>): Promise<void> => {
    for (const key of keys) await writes[key](values[key]);
  };

const saveSettings = saveInOrder(generatedUpdaters);

const SETTINGS_FORM_SAVERS: SettingsFormSavers = {
  addressLookup: addressLookupSaver,
  appleWallet: appleWalletSaver,
  attendeeColumnOrder: columnOrderSaver(
    "attendee",
    settings.update.attendeeColumnOrder,
    "settings.column_order.attendee_updated",
  ),
  bookingFee: {
    log: (value) => `Order fee set to ${value}%`,
    save: (value) => settings.update.bookingFee(String(value)),
  },
  businessEmail: {
    save: updateBusinessEmail,
    validate: (value) =>
      value === "" || isValidEmail(value) ? null : t("error.email_format"),
  },
  calendarFeeds: {
    log: ({ calendarFeedsEnabled, calendarFeedsGroupBy }) =>
      calendarFeedsEnabled
        ? `Calendar feeds enabled (${calendarFeedsGroupBy})`
        : "Calendar feeds disabled",
    save: saveSettings("calendarFeedsEnabled", "calendarFeedsGroupBy"),
  },
  customCss: {
    log: (value) =>
      value === "" ? "Custom CSS removed" : "Custom CSS updated",
    // Stored verbatim and served as a public stylesheet from /custom.css.
    save: settings.update.customCss,
  },
  emailTemplatesAdmin: emailTemplateSaver("admin"),
  emailTemplatesConfirmation: emailTemplateSaver("confirmation"),
  embedHosts: {
    log: removedOrUpdated(
      "success.embed_hosts_removed",
      "success.embed_hosts_updated",
    ),
    // An empty list parses to "" and validates fine, so clearing needs no case.
    save: (value) =>
      settings.update.embedHosts(parseEmbedHosts(value).join(", ")),
    validate: validateEmbedHosts,
  },
  externalOrder: { save: settings.update.externalOrderEnabled },
  googleWallet: googleWalletSaver,
  listingColumnOrder: columnOrderSaver(
    "listing",
    settings.update.listingColumnOrder,
    "settings.column_order.listing_updated",
  ),
  logisticsRunSheet: logisticsRunSheetSaver,
  paymentProvider: paymentProviderSaver,
  promoteChobbleTickets: {
    save: settings.update.promoteChobbleTickets,
    taskName: "promote-chobble-tickets",
  },
  showPublicApi: { save: settings.update.showPublicApi },
  siteFooter: {
    demoFields: FOOTER_DEMO_FIELDS,
    log: removedOrUpdated(
      "success.site_footer_removed",
      "success.site_footer_updated",
    ),
    save: settings.update.siteFooter,
  },
  smsGateway: smsGatewaySaver,
  tax: {
    log: () => t("settings.tax_saved"),
    save: saveTaxSettings,
  },
  terms: {
    demoFields: TERMS_DEMO_FIELDS,
    log: removedOrUpdated("success.terms_removed", "success.terms_updated"),
    save: settings.update.terms,
  },
  // The Site theme form also carries the "Underline links" box. An absent
  // box saves as off.
  theme: {
    log: ({ theme }) => `Theme set to ${theme}`,
    save: saveSettings("theme", "underlineLinks"),
  },
  warehouse: {
    save: saveSettings("warehouseReservedReady"),
    validate: () =>
      settingsRead.features.warehouse
        ? null
        : t("features.api_disabled", { feature: t("features.warehouse.name") }),
  },
};

/** The save route of one settings form. */
export const settingsFormRoute = <Name extends SettingsFormName>(
  name: Name,
): RequestRoute =>
  definitionHandler(SETTINGS_FORMS[name], SETTINGS_FORM_SAVERS[name]);
