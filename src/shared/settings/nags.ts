// effects: pure
/** Pure settings-configuration nag rules read from the loaded snapshot. */

import { settingsRead } from "#db/settings/read.ts";
import { compact } from "#fp";
import { isDomainsEnabled } from "#shared/config.ts";
import type { LabeledLink } from "#types";

/**
 * Return an ordered list of settings nags for incomplete configuration.
 * An empty array means no pending nags exist.
 */
export const getSettingsNagItems = (): LabeledLink[] =>
  compact([
    settingsRead.paymentProviderSetting === null
      ? {
          href: "/admin/settings/payment#settings-payment-provider",
          label:
            'Choose a payment provider on the settings page (saving "None" is fine).',
        }
      : null,
    settingsRead.businessEmail === ""
      ? {
          href: "/admin/settings/business-email#settings-business-email",
          label: "Set a business email so users have a contact address.",
        }
      : null,
    settingsRead.customDomain === "" &&
    settingsRead.bunnySubdomain === "" &&
    isDomainsEnabled()
      ? {
          href: "/admin/settings/domains#settings-custom-domain",
          label:
            "Set either a custom domain or a host subdomain in Domains settings.",
        }
      : null,
  ]);
