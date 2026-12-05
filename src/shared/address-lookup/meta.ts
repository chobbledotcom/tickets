// effects: pure
/** Pure address-lookup provider metadata and active-provider reader. */

import { settingsRead as settings } from "#db/settings/read.ts";
import type {
  AddressLookupProvider,
  AddressLookupProviderDefinition,
} from "./types.ts";

const UK_POSTCODE_REGEX = /^[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}$/;

/**
 * Normalise a UK postcode to uppercase with one space before the inward code.
 * Return null for anything that does not match a UK postcode.
 */
export const normaliseUkPostcode = (raw: string): string | null => {
  const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!UK_POSTCODE_REGEX.test(compact)) return null;
  return `${compact.slice(0, -3)} ${compact.slice(-3)}`;
};

/** Pure display and search-normalisation facts of one lookup provider. */
export type AddressLookupProviderMeta = Pick<
  AddressLookupProviderDefinition,
  "label" | "normaliseSearch" | "searchLabelKey"
>;

/** Every configurable lookup provider's pure metadata, keyed by setting value. */
export const ADDRESS_LOOKUP_PROVIDER_META: Record<
  AddressLookupProvider,
  AddressLookupProviderMeta
> = {
  easypostcodes: {
    label: "EasyPostcodes",
    normaliseSearch: normaliseUkPostcode,
    searchLabelKey: "address_lookup.search.postcode",
  },
};

/** The configured provider, or null when address lookup is off ("none"). */
export const activeAddressLookupProvider = (): AddressLookupProvider | null => {
  const provider = settings.addressLookup.provider;
  return provider === "none" ? null : provider;
};
