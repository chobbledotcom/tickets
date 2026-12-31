// effects: pure
/** The active visitor Listings link mode. While Categories is off, the public
 *  site always keeps the default Listings link. */

import type { SettingChoice } from "#shared/settings/values.ts";

export type PublicListingsMode = SettingChoice<"public_listings_mode">;

/** The public listings mode in force for the site's current feature flags. */
export const effectivePublicListingsMode = (
  categoriesEnabled: boolean,
  mode: PublicListingsMode,
): PublicListingsMode => (categoriesEnabled ? mode : "default");

/** Whether `/listings` serves a page under the site's current settings. */
export const publicListingsPageServes = (
  categoriesEnabled: boolean,
  mode: PublicListingsMode,
): boolean =>
  effectivePublicListingsMode(categoriesEnabled, mode) !== "categories";
