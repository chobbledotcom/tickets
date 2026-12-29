import { assert } from "@std/assert";
import { join } from "@std/path";
import * as v from "valibot";
import { requiredMapValue } from "#fp";
import { uniqueMapBy } from "#scripts/fp.ts";
import { projectRoot } from "#scripts/project-root.ts";
import type { ControlEvidence } from "#scripts/verify-models/spec.ts";

const requiredKinds = [
  "Assume",
  "Outside",
  "Domain",
  "Initially",
  "Action",
  "Invariant",
  "Fault",
] as const;
const kinds = v.picklist([...requiredKinds, "Law"]);
type Kind = v.InferOutput<typeof kinds>;
type Rule = Exclude<Kind, "Assume" | "Outside" | "Fault">;
type Line = { readonly number: number; readonly text: string };
type Section = {
  readonly kind: Kind;
  readonly title: string;
  readonly line: number;
  readonly lines: readonly Line[];
};
export type ModelText = {
  readonly module: string;
  readonly sections: readonly Section[];
};

export const heading = (block: Pick<Section, "kind" | "title">) =>
  `${block.kind}: ${block.title}`;

const uniqueIndex = <T>(
  items: readonly T[],
  key: (item: T) => string,
  where: (item: T) => string,
) =>
  uniqueMapBy(items, key, (name, group) => {
    throw new Error(`${where(group[1]!)}: duplicate ${name}.`);
  });

export const distinct = (label: string, items: readonly unknown[]): void => {
  assert(
    new Set(items).size === items.length,
    `${label} must contain distinct values.`,
  );
};

/** An assumption describes the boundary. It can never remove a state. */
const readSection = (
  module: string,
  lines: readonly string[],
  start: number,
  end: number,
): Section => {
  const line = start + 1;
  const label = lines[start]!;
  const match = /^(\w+): (\S.*)$/.exec(label);
  const kind = match?.[1];
  assert(
    v.is(kinds, kind),
    `${module}.model:${line}: unknown heading ${label}.`,
  );
  const body = lines.slice(line, end).flatMap((text, index) => {
    if (text === "") return [];
    return [{ number: line + index + 1, text: text.slice(2) }];
  });
  const note = kind === "Assume" || kind === "Outside";
  assert(
    note === (body.length === 0),
    `${module}.model:${line}: invalid body for ${label}.`,
  );
  return { kind, line, lines: body, title: match![2]! };
};

export const parseModel = (module: string, source: string): ModelText => {
  const lines = source.split(/\r?\n/).map((line) => line.trimEnd());
  assert(
    lines[0] === `Model: ${module}`,
    `Expected Model: ${module} on line 1.`,
  );
  const headings = lines.flatMap((text, index) => {
    if (index === 0 || !text) return [];
    if (/^\S/.test(text)) return [index];
    assert(
      /^ {2}\S/.test(text),
      `${module}.model:${index + 1}: indent a rule by two spaces.`,
    );
    return [];
  });
  const sections = headings.map((start, index) =>
    readSection(module, lines, start, headings[index + 1] ?? lines.length),
  );
  assert(
    lines.slice(1, headings[0]).every((line) => !line),
    `${module}: rule before first heading.`,
  );
  uniqueIndex(sections, heading, ({ line }) => `${module}.model:${line}`);
  for (const kind of requiredKinds) {
    assert(
      sections.some((s) => s.kind === kind),
      `${module}: missing ${kind} section.`,
    );
  }
  return { module, sections };
};

export const readModel = (module: string): ModelText =>
  parseModel(
    module,
    Deno.readTextFileSync(join(projectRoot, "verification", `${module}.model`)),
  );

/** Each fault selects one producer and its independent, phase-specific witnesses. */
export const faultPlan = <T extends Pick<ControlEvidence, "name" | "phase">>(
  text: ModelText,
  controls: readonly T[],
): readonly [T, ...T[]] => {
  const available = uniqueIndex(
    controls,
    (control) => control.name,
    () => text.module,
  );
  const faults = text.sections.filter((s) => s.kind === "Fault");
  const [first, ...rest] = faults.map(({ line, title, lines }) => {
    const control = available.get(title);
    const where = `${text.module}.model:${line}`;
    assert(control, `${where}: unknown fault ${title}.`);
    const expected =
      control.phase === "initial"
        ? "Reject the initial state"
        : "Reject the step";
    assert(
      lines.length === 1 && lines[0]!.text === expected,
      `${where}: expected ${expected} for ${title}.`,
    );
    return control;
  });
  assert(
    faults.length === controls.length,
    `${text.module}: missing fault declaration.`,
  );
  return [first!, ...rest];
};

type Slots = Readonly<Record<string, Readonly<Record<string, unknown>>>>;
type Words<S extends Slots> = { readonly [K in keyof S]: S[K][keyof S[K]] };
type Match = { rest: string; entries: readonly (readonly [string, unknown])[] };

/** Try every matching prefix. A longer phrase must not mask a second reading. */
export const phrase = <const S extends Slots>(template: string, slots: S) => {
  const parts = template.split(/\{([A-Za-z]\w*)\}/);
  const names = parts.filter((_, i) => i % 2 === 1);
  assert(
    names.length > 0 &&
      names.length === Object.keys(slots).length &&
      new Set(names).size === names.length &&
      names.every((name) => {
        if (!Object.hasOwn(slots, name)) return false;
        const words = Object.keys(slots[name]!);
        return words.length > 0 && words.every((word) => word !== "");
      }) &&
      !/[{}]/.test(parts.join("")),
    `Invalid vocabulary slots: ${template}.`,
  );
  const steps = names.map((name, i) => ({
    choices: Object.entries(slots[name]!).map(([word, value]) => ({
      value,
      word: word + parts[2 * i + 2]!,
    })),
    name,
  }));
  return (line: string): Words<S>[] => {
    const prefix = parts[0]!;
    if (!line.startsWith(prefix)) return [];
    const matches = steps.reduce<Match[]>(
      (matches, { choices, name }) =>
        matches.flatMap(({ rest, entries }) =>
          choices.flatMap(({ word, value }) =>
            rest.startsWith(word)
              ? [
                  {
                    entries: [...entries, [name, value] as const],
                    rest: rest.slice(word.length),
                  },
                ]
              : [],
          ),
        ),
      [{ entries: [], rest: line.slice(prefix.length) }],
    );
    return matches
      .filter((m) => m.rest === "")
      .map((m) => Object.fromEntries(m.entries) as Words<S>);
  };
};

/** Share the same vocabulary between instructions with the same slots. */
export const wording =
  <const S extends Slots>(slots: S) =>
  (template: string) =>
    phrase(template, slots);

type Reader = (line: string) => readonly unknown[];
type Phrases = Readonly<Record<string, string | Reader>>;
type Vocabulary = Readonly<
  Record<string, { kind: Rule; title: string; phrases: Phrases }>
>;
export type Bound<V extends Vocabulary> = {
  readonly [K in keyof V]: {
    readonly [P in keyof V[K]["phrases"]]: V[K]["phrases"][P] extends Reader
      ? ReturnType<V[K]["phrases"][P]>[number]
      : string;
  };
};

export const section = <P extends Phrases>(
  kind: Rule,
  title: string,
  phrases: P,
) => ({ kind, phrases, title });

/** A literal names a fixed instruction. Only a phrase can select values. */
const readings = (rule: string | Reader, text: string) =>
  typeof rule === "string" ? (rule === text ? [text] : []) : rule(text);

const bindSection = (module: string, block: Section, phrases: Phrases) => {
  const definitions = Object.entries(phrases);
  const where = `${module}.model:${block.line}`;
  const assignments = block.lines.map(({ number, text }) => {
    const matches = definitions.flatMap(([key, read]) =>
      readings(read, text).map((value) => [key, value] as const),
    );
    assert(
      matches.length === 1,
      `${module}.model:${number}: expected one meaning for "${text}", found ${matches.length}.`,
    );
    return { entry: matches[0]!, number };
  });
  const rows = uniqueIndex(
    assignments,
    ({ entry }) => entry[0],
    ({ number }) => `${module}.model:${number}`,
  );
  for (const [key] of definitions)
    assert(rows.has(key), `${where}: missing ${key} rule in ${block.title}.`);
  return Object.fromEntries(assignments.map(({ entry }) => entry));
};

/** Match in both directions. Unused definitions can hide a deleted law. */
export const bindModel = <V extends Vocabulary>(
  text: ModelText,
  vocabulary: V,
): Bound<V> => {
  const definitions = uniqueIndex(
    Object.entries(vocabulary),
    ([, rule]) => heading(rule),
    () => text.module,
  );
  const rules = text.sections.filter(
    ({ kind }) => kind !== "Assume" && kind !== "Outside" && kind !== "Fault",
  );
  const blocks = new Map(rules.map((rule) => [heading(rule), rule]));
  for (const rule of rules) {
    assert(
      definitions.has(heading(rule)),
      `${text.module}.model:${rule.line}: unknown ${heading(rule)}.`,
    );
  }
  const entries = Array.from(definitions, ([name, [key, rule]]) => {
    assert(blocks.has(name), `${text.module}: missing ${name}.`);
    return [
      key,
      bindSection(text.module, requiredMapValue(blocks, name), rule.phrases),
    ];
  });
  return Object.fromEntries(entries) as Bound<V>;
};

export const vocabularyFor =
  <V extends Vocabulary>(rules: V, validate?: (model: Bound<V>) => void) =>
  (text: ModelText) => {
    const model = bindModel(text, rules);
    validate?.(model);
    return model;
  };
