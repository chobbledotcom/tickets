// effects: pure
/**
 * The switch and choice settings of the registry. This module gives the
 * snapshot type and the default of each one. It also gives the options that a
 * settings form shows for a choice.
 */

import type { ChoiceOption } from "#shared/choice.ts";
import {
  type SettingDefinition,
  settingsOfKind,
} from "#shared/settings/registry.ts";

/** A switch or a choice: the snapshot holds its value, not a string. */
export type ValueSettingDefinition = Extract<
  SettingDefinition,
  { kind: "bool" | "choice" }
>;

type ChoiceSettingDefinition = Extract<
  ValueSettingDefinition,
  { kind: "choice" }
>;
type ChoiceSettingKey = ChoiceSettingDefinition["key"];

type ValueOf<Definition> = Definition extends {
  options: readonly (infer Option)[];
}
  ? Option
  : boolean;

/** The snapshot type of each switch and choice, keyed by its config key. */
export type ValueSettings = {
  [Definition in ValueSettingDefinition as Definition["key"]]: ValueOf<Definition>;
};

/** The values that one choice setting can hold. */
export type SettingChoice<Key extends ChoiceSettingKey> = ValueSettings[Key];

export const VALUE_SETTING_DEFINITIONS: readonly ValueSettingDefinition[] =
  settingsOfKind("bool", "choice");

/** One entry for each switch and choice, keyed by its config key. */
export const valueSettingTable = <Entry>(
  entryFor: (definition: ValueSettingDefinition) => Entry,
): Record<ValueSettingDefinition["key"], Entry> => {
  const entries = VALUE_SETTING_DEFINITIONS.map(
    (definition): [string, Entry] => [definition.key, entryFor(definition)],
  );
  return Object.fromEntries(entries) as Record<
    ValueSettingDefinition["key"],
    Entry
  >;
};

/** The value each switch and choice holds when its row is absent. */
export const VALUE_SETTING_DEFAULTS = valueSettingTable(
  (definition) => definition.default,
) as ValueSettings;

const CHOICE_VALUES = Object.fromEntries<readonly string[]>(
  settingsOfKind("choice").map((definition) => [
    definition.key,
    definition.options,
  ]),
) as { [Key in ChoiceSettingKey]: readonly SettingChoice<Key>[] };

/** The declared option values of one choice setting, in order. */
export const choiceValues = <Key extends ChoiceSettingKey>(
  key: Key,
): readonly SettingChoice<Key>[] => CHOICE_VALUES[key];

/** An absent or unknown choice takes the default from the same catalogue. */
export const choiceOrDefault =
  <Key extends ChoiceSettingKey>(key: Key) =>
  (raw: string | undefined): SettingChoice<Key> =>
    choiceValues(key).find((option) => option === raw) ??
    VALUE_SETTING_DEFAULTS[key];

/** A choice setting's options for a radio group or a dropdown: its values in
 *  the declared order, each with the label key that `labelKeys` gives it. */
export const choiceSettingOptions = <Key extends ChoiceSettingKey>(
  key: Key,
  labelKeys: Record<SettingChoice<Key>, string>,
): readonly ChoiceOption<SettingChoice<Key>>[] =>
  choiceValues(key).map((value) => ({ labelKey: labelKeys[value], value }));
