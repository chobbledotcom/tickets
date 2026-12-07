/** Loading one raw setting value through the production load path. */

import { settings } from "#db/settings.ts";

/** Save a value without a refresh of the local snapshot. */
export const storeSettingWithoutRefresh = (
  key: string,
  value: string,
): Promise<void> => settings.setRaw(key, value);

/** Write a raw value, drop the cached snapshot, and load just that key. The
 * caller asserts what the getter reads after the load. */
export const loadRawSetting = async (
  key: string,
  value: string,
): Promise<void> => {
  await storeSettingWithoutRefresh(key, value);
  settings.invalidateCache();
  await settings.loadKeys([key]);
};
