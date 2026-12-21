import { assert } from "@std/assert";
import type { TlaRecord } from "#scripts/verify-models/data.ts";

const literal = (text: string) =>
  JSON.parse(text.replace(/^TRUE$/, "true").replace(/^FALSE$/, "false"));

const clause = (term: string, before: TlaRecord) => {
  const match = /^(\w+)('?) (:=|=) (.+)$/.exec(term);
  assert(match, term);
  const [, name, prime, op, text] = match;
  assert(name && text && name in before);
  return {
    name,
    op,
    prime,
    value: text === name ? before[name] : literal(text),
  };
};

const definition = (data: string, operator: string) => {
  const start = `${operator} == `;
  const line = data.split("\n").find((row) => row.startsWith(start));
  assert(line, operator);
  return line.slice(start.length);
};

export const initialState = (data: string): TlaRecord =>
  Object.fromEntries(
    definition(data, "InitialValues")
      .split(" /\\ ")
      .map((term) => {
        const [name, text] = term.split(" := ");
        assert(name && text);
        return [name, literal(text)];
      }),
  );

export const allowed = (data: string, state: TlaRecord): boolean => {
  const bounds = definition(data, "InDomain");
  const bans = definition(data, "Allowed").split(" /\\ ~(");
  assert(bans[0]?.startsWith("~("));
  const inRange = bounds.split(" /\\ ").every((term) => {
    const [key, set] = term.split(" \\in ");
    assert(key && set);
    return set.slice(1, -1).split(", ").map(literal).includes(state[key]);
  });
  return (
    inRange &&
    !bans.some((ban) =>
      ban
        .slice(ban.startsWith("~(") ? 2 : 0, -1)
        .split(" /\\ ")
        .every((term) => {
          const { name, value } = clause(term, state);
          return state[name] === value;
        }),
    )
  );
};

/** Read only the actions that Advance enables. Omit the separate pause. */
export const successors = (data: string, before: TlaRecord): TlaRecord[] => {
  const choices = definition(data, "Advance").split(" \\/ ");
  const lines = data.split("\n");
  const actions = choices.flatMap((name) => {
    const start = lines.indexOf(`${name} ==`);
    assert(start >= 0, name);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => !line.startsWith("  \\/ ("));
    assert(end > 0, name);
    return rest.slice(0, end);
  });
  return actions.flatMap((line) => {
    const terms = line
      .slice(6, -1)
      .split(" /\\ ")
      .map((term) => clause(term, before));
    const guards = terms.filter((term) => !term.prime);
    assert(guards.every(({ op }) => op === "="));
    if (!guards.every(({ name, value }) => before[name] === value)) return [];
    const writes = terms.filter((term) => term.prime);
    assert(writes.every(({ op }) => op === ":="));
    const after = Object.fromEntries(
      writes.map(({ name, value }) => [name, value]),
    );
    assert(Object.keys(after).length === Object.keys(before).length);
    assert(Object.keys(after).length === writes.length);
    return [after];
  });
};
