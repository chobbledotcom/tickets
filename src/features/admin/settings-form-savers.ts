/**
 * How each settings form stores its values. The keys are the form names in
 * `SETTINGS_FORM_DEFINITIONS`, so a new form fails to compile until it has a
 * saver here. The definition supplies the reads, the choice checks, and the
 * redirect (see `settings-form-handler.ts`).
 */

import { updateBusinessEmail } from "#db/settings/business-email.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import { addressLookupSaver } from "#routes/admin/settings-address-lookup.ts";
import {
  definitionHandler,
  type SettingsFormSaver,
  type SettingsFormValues,
} from "#routes/admin/settings-form-handler.ts";
import { smsGatewaySaver } from "#routes/admin/settings-sms.ts";
import { saveTaxSettings } from "#routes/admin/settings-tax.ts";
import {
  appleWalletSaver,
  googleWalletSaver,
} from "#routes/admin/settings-wallets.ts";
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

/** The posted fee as a number. A blank is not a number, so the save
 *  refuses it. */
const bookingFeeOf = (value: string): number =>
  value === "" ? Number.NaN : Number(value);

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

const SETTINGS_FORM_SAVERS: SettingsFormSavers = {
  addressLookup: addressLookupSaver,
  appleWallet: appleWalletSaver,
  attendeeColumnOrder: columnOrderSaver(
    "attendee",
    settings.update.attendeeColumnOrder,
    "settings.column_order.attendee_updated",
  ),
  bookingFee: {
    log: (value) => `Order fee set to ${bookingFeeOf(value)}%`,
    save: (value) => settings.update.bookingFee(String(bookingFeeOf(value))),
    // The declared 0..10 bounds refuse an out-of-range number before this
    // check. This check refuses the blank.
    validate: (value) =>
      Number.isFinite(bookingFeeOf(value))
        ? null
        : t("error.booking_fee_range"),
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
    save: async ({ calendarFeedsEnabled, calendarFeedsGroupBy }) => {
      await settings.update.calendarFeedsEnabled(calendarFeedsEnabled);
      // The select has no invalidKey: a value it does not offer saves as
      // attendees.
      await settings.update.calendarFeedsGroupBy(
        calendarFeedsGroupBy === "listings" ? "listings" : "attendees",
      );
    },
  },
  customCss: {
    log: (value) =>
      value === "" ? "Custom CSS removed" : "Custom CSS updated",
    // Stored verbatim and served as a public stylesheet from /custom.css.
    save: settings.update.customCss,
  },
  dashboardType: {
    log: ({ dashboardType }) => `Dashboard type set to ${dashboardType}`,
    save: ({ dashboardType }) => settings.update.dashboardType(dashboardType),
  },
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
  listingMode: {
    log: ({ listingMode }) => `Listing mode set to ${listingMode}`,
    save: ({ listingMode }) => settings.update.listingMode(listingMode),
  },
  promoteChobbleTickets: {
    save: settings.update.promoteChobbleTickets,
    taskName: "promote-chobble-tickets",
  },
  publicListingsMode: {
    log: ({ publicListingsMode }) =>
      `Category menu links set to ${publicListingsMode}`,
    save: ({ publicListingsMode }) =>
      settings.update.publicListingsMode(publicListingsMode),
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
    save: async ({ theme, underlineLinks }) => {
      await settings.update.theme(theme);
      await settings.update.underlineLinks(underlineLinks);
    },
  },
};

/** The save route of one settings form. */
export const settingsFormRoute = <Name extends SettingsFormName>(
  name: Name,
): RequestRoute =>
  definitionHandler(SETTINGS_FORMS[name], SETTINGS_FORM_SAVERS[name]);
