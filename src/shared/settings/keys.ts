// effects: pure
import {
  type CatalogueEntry,
  SETTING_CATALOGUE,
} from "#shared/settings/catalogue.ts";

export type ConfigKey = CatalogueEntry["key"];

/** Each stored key under the plain name that code reads it by. The mapped type
 *  keeps one literal value per key, so a reader sees the stored key. */
export const CONFIG_KEYS = Object.fromEntries(
  SETTING_CATALOGUE.map(({ key }) => key)
    .toSorted((left, right) => left.localeCompare(right))
    .map((key) => [key.toUpperCase(), key]),
) as {
  readonly [Entry in CatalogueEntry as Uppercase<Entry["key"]>]: Entry["key"];
};
