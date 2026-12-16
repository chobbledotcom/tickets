import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { once } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import {
  cleanFacts,
  registeredModel,
} from "#test/scripts/verify-models/registered-model.ts";
import { records } from "#test-utils/tla-data.ts";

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

/** Shared evidence assertions for stock relationship trail models
 *  (StockListingLinks and StockKitLinks). */
export const describeLinkEvidence = (
  what: string,
  spec: {
    readonly controls: readonly (readonly [Values, Values])[];
    readonly examples: readonly Values[];
    readonly factSet: string;
    readonly initial: readonly unknown[];
    readonly keys: readonly string[];
    readonly module: string;
    readonly outcomes: Readonly<Record<string, readonly string[]>>;
  },
  more?: () => void,
): void => {
  const model = registeredModel(spec.module);
  const clean = once(async () => records(await model.data(), spec.factSet));
  const stateOf = (fact: CommandFact, side: "before" | "after") =>
    spec.keys.map((key) => fact[`${side}${key}`]);

  describe(`${what} evidence`, () => {
    more?.();

    it("connects every sampled command to the stated initial graph", async () => {
      const facts = await clean();
      expect(facts.map((fact) => stateOf(fact, "before"))).toEqual([
        spec.initial,
        ...facts.slice(0, -1).map((fact) => stateOf(fact, "after")),
      ]);
    });

    it("exercises each verdict and keeps the whole graph on each refusal", async () => {
      const facts = await clean();
      const observed = new Set(facts.map((f) => `${f.action}:${f.outcome}`));
      const expected = Object.entries(spec.outcomes).flatMap(
        ([action, values]) => values.map((value) => `${action}:${value}`),
      );
      expect(observed).toEqual(new Set(expected));
      const refused = facts.filter((f) => f.outcome !== "written");
      expect(refused.map((f) => stateOf(f, "after"))).toEqual(
        refused.map((f) => stateOf(f, "before")),
      );
      expect(facts).toEqual(
        expect.arrayContaining(
          spec.examples.map((row) => expect.objectContaining(row)),
        ),
      );
    });

    it("changes only the named victim in each negative control", async () => {
      const facts = await clean();
      expect(model.controls).toHaveLength(spec.controls.length);
      for (const [index, [sample, change]] of spec.controls.entries()) {
        const control = requireValue(
          model.controls[index],
          `Missing ${what} control`,
        );
        const victim = requireValue(
          facts.find((f) => holds(f, sample)),
          `Missing clean victim of ${control.name}`,
        );
        const changed = records(await control.data(), spec.factSet);
        expect(changed).toEqual(
          facts.map((fact) =>
            fact === victim ? { ...fact, ...change } : fact,
          ),
        );
      }
    });
  });
};
