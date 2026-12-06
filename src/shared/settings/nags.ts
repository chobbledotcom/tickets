// effects: pure
/** Pure settings-configuration nag rules read from the loaded snapshot. */

import { settingsRead } from "#db/settings/read.ts";
import { compact } from "#fp";
import { isBunnyCdnEnabled, isBunnyDnsEnabled } from "#shared/config.ts";
import type { NagItem } from "#types";

/**
 * Return an ordered list of settings nags for incomplete configuration.
 * An empty array means no pending nags exist.
 */
export const getSettingsNagItems = (): NagItem[] =>
  compact([
    settingsRead.paymentProviderSetting === null
      ? {
          href: "/admin/settings#settings-payment-provider",
          id: "payment-provider",
          label:
            'Choose a payment provider on the settings page (saving "None" is fine).',
        }
      : null,
    settingsRead.businessEmail === ""
      ? {
          href: "/admin/settings#settings-business-email",
          id: "business-email",
          label: "Set a business email so users have a contact address.",
        }
      : null,
    settingsRead.customDomain === "" &&
    settingsRead.bunnySubdomain === "" &&
    (isBunnyCdnEnabled() || isBunnyDnsEnabled())
      ? {
          href: "/admin/settings-advanced#settings-custom-domain",
          id: "domain",
          label:
            "Set either a custom domain or a host subdomain in advanced settings.",
        }
      : null,
  ]);
