// effects: pure
import type { SettingChoice } from "#shared/settings/values.ts";

/** How the public listings page presents each listing: the classic text
 *  cards, or the product-card gallery. */
export type ListingMode = SettingChoice<"listing_mode">;
