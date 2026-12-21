/**
 * How each settings form stores its values. The keys are the form names in
 * `SETTINGS_FORM_DEFINITIONS`, so a new form fails to compile until it has a
 * saver here. The definition supplies the reads, the choice checks, and the
 * redirect (see `form-handler.ts`).
 */

import { generatedUpdaters } from "#db/settings/accessors.ts";
import { settingsRead } from "#db/settings/read.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import { addressLookupSaver } from "#routes/admin/settings/address-lookup.ts";
import {
  definitionHandler,
  type SettingsFormSaver,
  type SettingsFormValues,
} from "#routes/admin/settings/form-handler.ts";
import { toggleMessage } from "#routes/admin/settings/helpers.ts";
import { smsGatewaySaver } from "#routes/admin/settings/sms.ts";
import { saveTaxSettings } from "#routes/admin/settings/tax.ts";
import {
  appleWalletSaver,
  googleWalletSaver,
} from "#routes/admin/settings/wallets.ts";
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

type SettingsForms = typeof SETTINGS_FORMS;

type SettingsFormSavers = {
  readonly [Name in SettingsFormName]: SettingsFormSaver<
    SettingsFormValues<SettingsForms[Name]>
  >;
};

/** A settings save log line: the removed message when the value is empty,
 * the updated message otherwise. */
const removedOrUpdated =
  <Key extends string>(key: Key, removedKey: string, updatedKey: string) =>
  (values: Record<Key, string>): string =>
    values[key] === "" ? t(removedKey) : t(updatedKey);

const textSetting = <Key extends "businessEmail" | "customCss">(
  key: Key,
  empty: string,
): SettingsFormSaver<Record<Key, string>> => ({
  log: (values, label) => `${label} ${values[key] === "" ? empty : "updated"}`,
  save: (values) => settings.update[key](values[key]),
});

/** The saver of the listing or attendee column-order form. */
const columnOrderSaver = (
  kind: keyof typeof configurableTableLayouts,
  update: (value: string) => Promise<void>,
  updatedKey: string,
): SettingsFormSaver<{ columnOrder: string }> => {
  const layout = configurableTableLayouts[kind];
  return {
    log: () => t(updatedKey),
    save: ({ columnOrder }) => update(columnOrder),
    validate: ({ columnOrder }) =>
      layout.validate(columnOrder) === null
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
    log: ({ bookingFee }) => `Order fee set to ${bookingFee}%`,
    save: ({ bookingFee }) => settings.update.bookingFee(String(bookingFee)),
  },
  businessEmail: textSetting("businessEmail", "cleared"),
  calendarFeeds: {
    log: ({ calendarFeedsEnabled, calendarFeedsGroupBy }) =>
      calendarFeedsEnabled
        ? `Calendar feeds enabled (${calendarFeedsGroupBy})`
        : "Calendar feeds disabled",
    save: saveSettings("calendarFeedsEnabled", "calendarFeedsGroupBy"),
  },
  customCss: textSetting("customCss", "removed"),
  embedHosts: {
    log: removedOrUpdated(
      "embedHosts",
      "success.embed_hosts_removed",
      "success.embed_hosts_updated",
    ),
    // An empty list parses to "" and validates fine, so clearing needs no case.
    save: ({ embedHosts }) =>
      settings.update.embedHosts(parseEmbedHosts(embedHosts).join(", ")),
    validate: ({ embedHosts }) => validateEmbedHosts(embedHosts),
  },
  externalOrder: {
    log: ({ externalOrderEnabled }, label) =>
      toggleMessage(label, externalOrderEnabled),
    save: saveSettings("externalOrderEnabled"),
  },
  googleWallet: googleWalletSaver,
  listingColumnOrder: columnOrderSaver(
    "listing",
    settings.update.listingColumnOrder,
    "settings.column_order.listing_updated",
  ),
  promoteChobbleTickets: {
    save: settings.update.promoteChobbleTickets,
    taskName: "promote-chobble-tickets",
  },
  showPublicApi: {
    log: ({ showPublicApi }, label) => toggleMessage(label, showPublicApi),
    save: saveSettings("showPublicApi"),
  },
  siteFooter: {
    demoFields: FOOTER_DEMO_FIELDS,
    log: removedOrUpdated(
      "siteFooter",
      "success.site_footer_removed",
      "success.site_footer_updated",
    ),
    save: saveSettings("siteFooter"),
  },
  smsGateway: smsGatewaySaver,
  tax: {
    log: () => t("settings.tax_saved"),
    save: saveTaxSettings,
  },
  terms: {
    demoFields: TERMS_DEMO_FIELDS,
    log: removedOrUpdated(
      "termsAndConditions",
      "success.terms_removed",
      "success.terms_updated",
    ),
    save: ({ termsAndConditions }) => settings.update.terms(termsAndConditions),
  },
  // The Site theme form also carries the "Underline links" box. An absent
  // box saves as off.
  theme: {
    log: ({ theme }) => `Theme set to ${theme}`,
    save: saveSettings("theme", "underlineLinks"),
  },
  warehouse: {
    save: async ({ warehouseReservedReady }) => {
      if (!settingsRead.features.warehouse) {
        return {
          error: t("features.api_disabled", {
            feature: t("features.warehouse.name"),
          }),
          status: 403,
        };
      }
      await generatedUpdaters.warehouseReservedReady(warehouseReservedReady);
      return null;
    },
  },
};

/** The save route of one settings form. */
export const settingsFormRoute = <Name extends SettingsFormName>(
  name: Name,
): RequestRoute =>
  definitionHandler(SETTINGS_FORMS[name], SETTINGS_FORM_SAVERS[name]);
