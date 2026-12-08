import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { records } from "#test-utils/tla-data.ts";
import { cleanFacts, registeredModel } from "./registered-model.ts";

const commands = (module: string) => records(module, "CommandFacts");

/** One observed command of a stock model. */
export type CommandFact = ReturnType<typeof commands>[number];

type Values = Readonly<Record<string, unknown>>;

/** Whether one fact holds each of the named values. */
export const holds = (fact: CommandFact, values: Values) =>
  Object.entries(values).every(([key, value]) => fact[key] === value);

/** The tests that the command model of each stock record shares. `wanted`
 *  names each case that the facts must hold, and `caseOf` names the case of
 *  one fact. `outcomes` gives the count of facts for each verdict. `controls`
 *  gives each negative control: the fact that it changes, and the change.
 *  `more` adds the tests of one record. */
export const describeCommandEvidence = (
  what: string,
  module: string,
  spec: {
    readonly caseOf: (fact: CommandFact) => string;
    readonly controls: readonly (readonly [Values, Values])[];
    readonly outcomes: Readonly<Record<string, number>>;
    readonly wanted: readonly string[];
  },
  more: (clean: () => CommandFact[]) => void,
): void => {
  const { data, controls } = registeredModel(module);
  const [clean, setClean] = cleanFacts<CommandFact[]>(what);

  describe(`${what} command evidence`, () => {
    beforeAll(async () => {
      setClean(commands(await data()));
    });

    it("observes each command once against each case", () => {
      expect(clean().map(spec.caseOf).toSorted()).toEqual(
        spec.wanted.toSorted(),
      );
    });

    it("observes each verdict that the model rules name", () => {
      expect(
        Object.fromEntries(
          Object.keys(spec.outcomes).map((outcome) => [
            outcome,
            clean().filter((fact) => fact.outcome === outcome).length,
          ]),
        ),
      ).toEqual(spec.outcomes);
      expect(clean()).toHaveLength(spec.wanted.length);
    });

    it("changes exactly one fact in each negative control", async () => {
      const changed = await Promise.all(
        controls.map(async (control) =>
          commands(await control.data()).filter(
            (fact) => !clean().some((kept) => holds(kept, fact)),
          ),
        ),
      );
      expect(changed).toEqual(
        spec.controls.map(([victim, change]) => [
          { ...clean().find((fact) => holds(fact, victim)), ...change },
        ]),
      );
    });

    more(clean);
  });
};
