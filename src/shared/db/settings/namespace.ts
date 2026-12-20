// effects: pure
/**
 * Assembly of the `settings` namespace from its separate parts.
 *
 * Each part contributes getters, so the parts merge by property descriptor. A
 * spread calls every getter once, at assembly time, and freezes the answer
 * it returned then.
 */

import {
  type SettingsData,
  type StringSettingKey,
  snap,
} from "#db/settings/snapshot.ts";
import { memoizeLast } from "#shared/remembered.ts";

/** Copy `props` onto `target`, so that a getter stays a getter. */
export const withProperties = <T extends object, P extends object>(
  target: T,
  props: P,
): T & P => {
  Object.defineProperties(target, Object.getOwnPropertyDescriptors(props));
  return target as T & P;
};

/** Snapshot keys whose stored value is a plain string, so a pure parser can
 *  read it. Sealed fields are out: their stored value is still ciphertext. */
type PlainStringKey = {
  [K in keyof SettingsData]: SettingsData[K] extends string ? K : never;
}[keyof SettingsData];

/** A parsed read: the field and the pure parser that turns its string into
 *  its domain value. */
type ParsedSpec<TValue> = {
  key: PlainStringKey;
  parse: (stored: string) => TValue;
};

/** One stored-setting getter. A plain read returns the field as its own
 *  type. {@link isSet} answers whether the field is set. {@link parsed}
 *  decodes a stored string and memoizes by stored value. */
type StoredSettingSpec =
  | keyof SettingsData
  | { isSet: StringSettingKey }
  | { parsed: ParsedSpec<unknown> };

/** The getter type for one spec. A plain read returns the field's own type.
 *  An is-set entry is a boolean. A parsed entry has the parser's return type. */
type GetterFor<Spec extends StoredSettingSpec> = Spec extends {
  isSet: StringSettingKey;
}
  ? boolean
  : Spec extends { parsed: ParsedSpec<infer TValue> }
    ? TValue
    : Spec extends keyof SettingsData
      ? SettingsData[Spec]
      : never;

/** Mark a stored string setting as an is-set getter: true unless the stored
 *  value is the empty string. */
export const isSet = <K extends StringSettingKey>(key: K): { isSet: K } => ({
  isSet: key,
});

/** Mark a stored string setting as a memoized parsed getter. */
export const parsed = <TValue>(
  key: PlainStringKey,
  parse: (stored: string) => TValue,
): { parsed: ParsedSpec<TValue> } => ({ parsed: { key, parse } });

const readerFor = (spec: StoredSettingSpec): (() => unknown) => {
  if (typeof spec === "string") return () => snap(spec);
  if ("isSet" in spec) return () => snap(spec.isSet) !== "";
  const decode = memoizeLast(spec.parsed.parse);
  return () => decode(snap(spec.parsed.key));
};

/** Live getters for stored settings: one per name, built with defineProperty
 *  so a getter survives every later merge. */
export const snapGetters = <T extends Record<string, StoredSettingSpec>>(
  fields: T,
): { [N in keyof T]: GetterFor<T[N]> } => {
  const getters = {} as { [N in keyof T]: GetterFor<T[N]> };
  for (const [name, spec] of Object.entries(fields)) {
    Object.defineProperty(getters, name, {
      enumerable: true,
      get: readerFor(spec),
    });
  }
  return getters;
};
