// effects: pure
import {
  type AccessorConfig,
  SETTING_CATALOGUE,
  type StringStorage,
  type StringTag,
} from "#shared/settings/catalogue.ts";
import { CONFIG_KEYS, type ConfigKey } from "#shared/settings/keys.ts";

export type { ConfigKey };
export { CONFIG_KEYS };

const SETTING_DEFINITIONS = SETTING_CATALOGUE.filter(
  (entry) => entry.kind !== "snapshot" && entry.kind !== "control",
);

export type SettingDefinition = (typeof SETTING_DEFINITIONS)[number];

export type StringSettingDefinition = Extract<
  SettingDefinition,
  { kind: "string" }
>;
export type StringSettingKey = StringSettingDefinition["key"];

type SettingKind = SettingDefinition["kind"];

/** The registry entries of the given kinds, in registry order. */
export const settingsOfKind = <Kind extends SettingKind>(
  ...kinds: Kind[]
): readonly Extract<SettingDefinition, { kind: Kind }>[] => {
  const wanted = new Set<SettingKind>(kinds);
  return SETTING_DEFINITIONS.filter(
    (definition): definition is Extract<SettingDefinition, { kind: Kind }> =>
      wanted.has(definition.kind),
  );
};

export const STRING_SETTING_DEFINITIONS = settingsOfKind("string");

type SettingWithAccessor = Extract<
  StringSettingDefinition,
  { accessor: AccessorConfig }
>;

export type StringAccessorName = SettingWithAccessor["accessor"]["name"];

type SettingForAccessor<Name extends StringAccessorName> = Extract<
  SettingWithAccessor,
  { accessor: { name: Name } }
>;

type AccessorSpecFor<Name extends StringAccessorName> =
  SettingForAccessor<Name> extends {
    accessor: { readOnly: true };
    key: infer Key extends StringSettingKey;
  }
    ? { key: Key; readOnly: true }
    : SettingForAccessor<Name> extends {
          key: infer Key extends StringSettingKey;
        }
      ? { key: Key }
      : never;

export type AccessorSpec = {
  [Name in StringAccessorName]: AccessorSpecFor<Name>;
}[StringAccessorName];

export type StringAccessors = {
  readonly [Name in StringAccessorName]: AccessorSpecFor<Name>;
};

const hasAccessor = (
  definition: StringSettingDefinition,
): definition is SettingWithAccessor => "accessor" in definition;

const accessorSpec = (definition: SettingWithAccessor): AccessorSpec => {
  if ("readOnly" in definition.accessor && definition.accessor.readOnly) {
    return { key: definition.key, readOnly: true } as AccessorSpec;
  }
  return { key: definition.key } as AccessorSpec;
};

export const STRING_ACCESSORS = Object.fromEntries(
  STRING_SETTING_DEFINITIONS.filter(hasAccessor).map((definition) => [
    definition.accessor.name,
    accessorSpec(definition),
  ]),
) as StringAccessors;

const keysWithStorage = (storage: StringStorage): readonly StringSettingKey[] =>
  STRING_SETTING_DEFINITIONS.filter(
    (definition) => definition.storage === storage,
  ).map((definition) => definition.key);

const keysWithTag = (tag: StringTag): readonly StringSettingKey[] =>
  STRING_SETTING_DEFINITIONS.filter(
    (definition) =>
      "tags" in definition &&
      (definition.tags as readonly StringTag[]).includes(tag),
  ).map((definition) => definition.key);

export const PLAINTEXT_KEYS = keysWithStorage("plaintext");
export const ENCRYPTED_KEYS = keysWithStorage("encrypted");

/** Keys that registration emails read before delivery. */
export const EMAIL_SETTINGS: readonly string[] = [
  CONFIG_KEYS.BUSINESS_EMAIL,
  CONFIG_KEYS.EMAIL_PROVIDER,
  CONFIG_KEYS.CHOBBLE_CREDIT_IN_EMAILS,
  ...keysWithTag("emailBody"),
];
