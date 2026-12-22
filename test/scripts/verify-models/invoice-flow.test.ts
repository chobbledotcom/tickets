// test-groups: run-alone
/** The model database owns the application client and key for this file. */
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { TlaRecord } from "#scripts/verify-models/data.ts";
import { records } from "#test-utils/tla-data.ts";
import { cleanFacts, registeredModel } from "./registered-model.ts";

const model = registeredModel("InvoiceFlow");
const [facts, setFacts] = cleanFacts<TlaRecord[]>("invoice");
const statuses = ["absent", "new", "cancelled", "paid"];

/** Keep the two numbers distinct, even when both are free. */
const states = statuses.flatMap((statusBefore) =>
  statuses.flatMap((otherBefore) =>
    statusBefore === "new" && otherBefore === "new"
      ? []
      : [1, 2].map((slot) => ({ otherBefore, slot, statusBefore })),
  ),
);

const expectAttempt = (
  input: Record<string, number | string>,
  accepted: boolean,
  statusAfter: string,
) => {
  const fields = Object.entries(input);
  const matching = facts().filter((fact) =>
    fields.every(([field, value]) => fact[field] === value),
  );
  expect(matching).toEqual([
    { ...input, accepted, otherAfter: input.otherBefore, statusAfter },
  ]);
};

describe("invoice flow checker data", () => {
  beforeAll(async () => {
    setFacts(records(await model.data(), "Attempts"));
  });

  it("only a current draft can use a free number with no open invoice", () => {
    for (const state of states) {
      const { statusBefore, otherBefore } = state;
      const free = statusBefore === "absent" && otherBefore !== "new";
      const create = { ...state, expectedAmount: 2, kind: "create" };
      expectAttempt(
        { ...create, liveAmount: 2 },
        free,
        free ? "new" : statusBefore,
      );
      expectAttempt({ ...create, liveAmount: 1 }, false, statusBefore);
    }
  });

  it("the first invoice needs a positive amount equal to the live balance", () => {
    for (const slot of [1, 2]) {
      const create = {
        kind: "create",
        otherBefore: "absent",
        slot,
        statusBefore: "absent",
      };
      expectAttempt(
        { ...create, expectedAmount: 1, liveAmount: 1 },
        true,
        "new",
      );
      expectAttempt(
        { ...create, expectedAmount: 1, liveAmount: 2 },
        false,
        "absent",
      );
      expectAttempt(
        { ...create, expectedAmount: 2, liveAmount: 0 },
        false,
        "absent",
      );
      expectAttempt(
        { ...create, expectedAmount: 0, liveAmount: 0 },
        false,
        "absent",
      );
    }
  });

  const stored = states.filter((state) => state.statusBefore !== "absent");

  it("only an open invoice can be cancelled", () => {
    for (const state of stored) {
      const open = state.statusBefore === "new";
      expectAttempt(
        { ...state, expectedAmount: 2, kind: "cancel", liveAmount: 2 },
        open,
        open ? "cancelled" : state.statusBefore,
      );
    }
  });

  it("settlement needs an open invoice and the exact balance", () => {
    for (const state of stored) {
      // Settlement targets the attendee's open invoice, not a chosen number.
      if (state.otherBefore === "new") continue;
      const open = state.statusBefore === "new";
      const settle = { ...state, expectedAmount: 2, kind: "settle" };
      expectAttempt(
        { ...settle, liveAmount: 2 },
        open,
        open ? "paid" : state.statusBefore,
      );
      expectAttempt({ ...settle, liveAmount: 1 }, false, state.statusBefore);
    }
  });

  const controls = [
    {
      kind: "create",
      liveAmount: 2,
      otherBefore: "new",
      statusBefore: "absent",
    },
    {
      kind: "cancel",
      liveAmount: 2,
      otherBefore: "absent",
      statusBefore: "cancelled",
    },
    {
      kind: "create",
      liveAmount: 1,
      otherBefore: "absent",
      statusBefore: "absent",
    },
    {
      kind: "create",
      liveAmount: 2,
      otherBefore: "absent",
      statusBefore: "paid",
    },
  ];

  for (const [index, input] of controls.entries()) {
    const control = model.controls[index]!;
    it(`the control for ${control.name} changes only the refused outcome`, async () => {
      const victim = { ...input, expectedAmount: 2, slot: 1 };
      const refused = {
        ...victim,
        accepted: false,
        otherAfter: victim.otherBefore,
        statusAfter: victim.statusBefore,
      };
      expect(facts()).toContainEqual(refused);
      const corrupted = records(await control.data(), "Attempts");
      const changed = corrupted.filter(
        (fact, i) => fact.accepted !== facts()[i]!.accepted,
      );
      expect(changed).toEqual([
        { ...refused, accepted: true, statusAfter: "new" },
      ]);
      expect(
        corrupted.map((fact) => (fact === changed[0] ? refused : fact)),
      ).toEqual(facts());
    });
  }
});
