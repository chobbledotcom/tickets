/**
 * Generated accessor pairs (sync getter + async writer) and the typed update
 * factories they share.
 *
 * One registry entry creates both the sync getter (`settings.<name>`) and,
 * unless it is read-only, the matching writer (`settings.update.<name>`). A
 * string entry names its accessor and stores by its storage mode. A switch or
 * a choice takes its name from its config key.
 *
 * `rawUpdate` / `boolUpdate` / `timestampUpdate` also back the hand-written
 * writers (raw strings, last-modified timestamps).
 */

import { snapGetters } from "#db/settings/namespace.ts";
import {
  encryptedUpdate,
  plaintextUpdate,
  writeRaw,
} from "#db/settings/raw-writes.ts";
import {
  type BoolSettingKey,
  type SettingsData,
  setSnapshotField,
} from "#db/settings/snapshot.ts";
import { type CamelWord, fieldName } from "#shared/column-names.ts";
import { nowIso } from "#shared/now.ts";
import {
  type AccessorSpec,
  ENCRYPTED_KEYS,
  PLAINTEXT_KEYS,
  STRING_ACCESSORS,
  type StringAccessors,
} from "#shared/settings/registry.ts";
import {
  VALUE_SETTING_DEFINITIONS,
  type ValueSettingDefinition,
} from "#shared/settings/values.ts";

/** Sync getter per accessor entry, typed by the underlying snapshot field so
 * sealed settings (for example, the bulk-email draft) keep their brand. */
type StringGetters = {
  readonly [K in keyof StringAccessors]: SettingsData[StringAccessors[K]["key"]];
};

/** Writable accessor names (entries without readOnly). */
type WritableAccessor = {
  [K in keyof StringAccessors]: StringAccessors[K] extends { readOnly: true }
    ? never
    : K;
}[keyof StringAccessors];

/** Async writer per writable accessor entry, typed like its getter so a sealed
 * setting can only be written with a correctly-sealed value. */
type StringUpdaters = {
  [K in WritableAccessor]: (
    v: SettingsData[StringAccessors[K]["key"]],
  ) => Promise<void>;
};

type ReadableValueSetting = Exclude<ValueSettingDefinition, { access: "none" }>;
type WritableValueSetting = Exclude<
  ReadableValueSetting,
  { access: "readOnly" }
>;

type ValueGetters = {
  readonly [Definition in ReadableValueSetting as CamelWord<
    Definition["key"]
  >]: SettingsData[Definition["key"]];
};

type ValueUpdaters = {
  [Definition in WritableValueSetting as CamelWord<Definition["key"]>]: (
    v: SettingsData[Definition["key"]],
  ) => Promise<void>;
};

const ENCRYPTED_KEY_SET: ReadonlySet<string> = new Set(ENCRYPTED_KEYS);

export { ENCRYPTED_KEY_SET };

/** Plaintext keys as a Set for fast membership checks during snapshot apply. */
export const PLAINTEXT_KEY_SET: ReadonlySet<string> = new Set(PLAINTEXT_KEYS);

/**
 * Factory: write a raw string and mirror into the snapshot field of the same
 * name. `serialize` defaults to `String` so a boolean or timestamp writer is
 * just a rawUpdate that knows how to render its value.
 */
export const rawUpdate =
  <K extends keyof SettingsData>(
    key: K,
    serialize: (v: SettingsData[K]) => string = String,
  ) =>
  async (v: SettingsData[K]): Promise<void> => {
    await writeRaw(key, serialize(v));
    setSnapshotField(key, v);
  };

/** Factory: write a boolean as "true"/"false" and mirror into the snapshot. */
export const boolUpdate = <K extends BoolSettingKey>(key: K) =>
  rawUpdate(key, (v) => (v ? "true" : "false"));

/** Factory: write the current ISO timestamp to a config key and mirror into the
 *  snapshot (a "last modified at" writer). */
export const timestampUpdate =
  <K extends keyof SettingsData>(key: K) =>
  async (): Promise<void> => {
    const ts = nowIso();
    await writeRaw(key, ts);
    setSnapshotField(key, ts as SettingsData[K]);
  };

/** One generated accessor: its name, the snapshot field its getter reads, and
 *  its writer, or null when it has none. */
type AccessorEntry = {
  name: string;
  key: keyof SettingsData;
  write: ((v: never) => Promise<void>) | null;
};

const stringWriter = (spec: AccessorSpec): AccessorEntry["write"] => {
  if ("readOnly" in spec && spec.readOnly) return null;
  if (ENCRYPTED_KEY_SET.has(spec.key)) return encryptedUpdate(spec.key);
  return plaintextUpdate(spec.key);
};

const valueWriter = (
  definition: ReadableValueSetting,
): AccessorEntry["write"] => {
  if ("access" in definition) return null;
  if (definition.kind === "bool") return boolUpdate(definition.key);
  return rawUpdate(definition.key);
};

const isReadable = (
  definition: ValueSettingDefinition,
): definition is ReadableValueSetting =>
  !("access" in definition && definition.access === "none");

const stringEntry = ([name, spec]: [string, AccessorSpec]): AccessorEntry => ({
  key: spec.key,
  name,
  write: stringWriter(spec),
});

const valueEntry = (definition: ReadableValueSetting): AccessorEntry => ({
  key: definition.key,
  name: fieldName(definition.key),
  write: valueWriter(definition),
});

/** Build the generated getters and updaters over the registry. */
const buildAccessors = (): {
  getters: StringGetters & ValueGetters;
  updaters: StringUpdaters & ValueUpdaters;
} => {
  const entries = [
    ...Object.entries<AccessorSpec>(STRING_ACCESSORS).map(stringEntry),
    ...VALUE_SETTING_DEFINITIONS.filter(isReadable).map(valueEntry),
  ];
  const getters = snapGetters(
    Object.fromEntries(entries.map((entry) => [entry.name, entry.key])),
  );
  const updaters = Object.fromEntries(
    entries.flatMap((entry) =>
      entry.write === null ? [] : [[entry.name, entry.write]],
    ),
  );
  return {
    getters: getters as StringGetters & ValueGetters,
    updaters: updaters as StringUpdaters & ValueUpdaters,
  };
};

/** Built accessor pairs: getters to merge onto the namespace, writers to
 *  spread onto `settings.update`. */
export const generatedAccessors = buildAccessors();
