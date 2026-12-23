import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { assessTax } from "#shared/tax/assessment.ts";
import { TAX_EVENTS, TAX_NODES, taxNodeOf } from "#shared/tax/machine-spec.ts";
import {
  bases,
  SETTINGS,
  taxEvent,
} from "#test/shared/tax/machine-spec/examples.ts";
import { EXPECTED_MOVES } from "#test/shared/tax/machine-spec/expected-moves.ts";
import {
  registerConformanceSweep,
  registerDrivenExportsCheck,
  registerTableChecks,
} from "#test-utils/machine-spec.ts";

const taxSourceDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../src/shared/tax",
);

describe("VAT assessment contract", () => {
  const spec = {
    events: TAX_EVENTS,
    moves: EXPECTED_MOVES,
    nodeOf: taxNodeOf,
    nodes: TAX_NODES,
  };
  registerConformanceSweep(spec);
  registerTableChecks(spec, { events: 15, nodes: 2, shapes: 980 });
  registerDrivenExportsCheck(taxSourceDir, "machine-spec.ts", [
    {
      file: "transitions.ts",
      notTransitions: {
        sameTaxPolicy: "transitions.test.ts checks policy equality",
      },
    },
  ]);

  it("names each owner action and declares that none sends money", () => {
    const actions = [
      ...Object.keys(EXPECTED_MOVES.active),
      "save_stale",
      "refund_stale",
      "charge_stale",
      "charge_add_stale",
    ];
    expect(TAX_EVENTS.map(({ id }) => id).toSorted()).toEqual(
      actions.toSorted(),
    );
    for (const event of TAX_EVENTS) {
      expect(event.actor).toBe("owner");
      expect(event.labelKey).toBe(`schema.vat.edge.${event.id}`);
      expect(event.movesMoney).toBe(false);
    }
  });

  it("pairs every original sale with each site policy at revisions zero and two", () => {
    const policies = Object.entries(SETTINGS).map(([event, policy]) => ({
      id: event.slice("setting_".length),
      policy,
    }));
    const sales = Object.entries(bases).flatMap(([name, basis]) =>
      policies.map(({ id, policy }) => ({
        assessment: assessTax(basis, policy),
        sale: `${name}/${id}`,
      })),
    );
    const sites = policies.flatMap(({ id, policy }) =>
      [0, 2].map((revision) => ({
        revision,
        setting: policy,
        site: `${id}/${revision}`,
      })),
    );
    for (const { id, reps } of TAX_NODES) {
      const states = new Map(reps.map(({ tag, state }) => [tag, state]));
      for (const { sale, assessment } of sales) {
        for (const { revision, setting, site } of sites) {
          const tag = `${sale}/${site}`;
          expect(states.get(tag), tag).toEqual({
            booking: { assessment, kind: id, revision },
            setting,
          });
        }
      }
    }
  });

  it("edits the first charge without a change to the extra charge", () => {
    const initial = TAX_NODES[0]!.reps[0]!.state;
    const added = taxEvent("charge_add").run(initial);
    const edited = taxEvent("charge").run(added);
    expect(edited.booking.assessment.basis.charges).toEqual([
      { gross: 7 },
      { gross: 11 },
    ]);
  });

  it("replays and returns A → B → A from the original listed basis", () => {
    const save = taxEvent("save");
    for (const { state } of TAX_NODES[0]!.reps) {
      const initial = structuredClone(state);
      const first = save.run(initial);
      expect(save.run(first)).toEqual(first);
      const back = save.run({
        ...first,
        setting: state.booking.assessment.policy,
      });
      expect(back.booking.assessment).toEqual(state.booking.assessment);
      expect(back.booking.assessment.basis).toEqual(
        state.booking.assessment.basis,
      );
    }
  });
});
