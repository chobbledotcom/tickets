import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { records } from "#test-utils/tla-data.ts";
import { cleanFacts, registeredModel } from "./registered-model.ts";

const { data, controls } = registeredModel("StockLocationCommands");
const commands = (module: string) => records(module, "CommandFacts");
type DecodedRecord = ReturnType<typeof commands>[number];
const [clean, setClean] = cleanFacts<DecodedRecord[]>("stock location");

/* jscpd:ignore-start -- static data, not code */
const EVENTS = [
  "mark_full",
  "reopen",
  "quarantine",
  "start_maintenance",
  "retire",
];
const STATUSES = ["active", "full", "quarantine", "maintenance", "retired"];

/** The count of facts for each outcome. Each outcome must have a fact. */
const OUTCOMES = {
  location_closed: 1,
  location_missing: 1,
  not_empty: 5,
  not_retired: 8,
  notFound: 7,
  parent_closed: 2,
  refused: 19,
  stale: 54,
  written: 57,
};

/** Each negative control, with the fact that it changes. */
const CONTROLS = [
  [
    {
      action: "reopen",
      beforeChild: false,
      beforeStatus: "quarantine",
      outcome: "stale",
    },
    { afterRevision: 4, afterStatus: "active", outcome: "written" },
  ],
  [{ action: "delete", beforeStatus: "absent" }, { outcome: "failed" }],
  [
    {
      action: "retire",
      beforeChild: true,
      beforeStatus: "active",
      outcome: "not_empty",
    },
    { afterRevision: 2, afterStatus: "retired", outcome: "written" },
  ],
  [
    { action: "add_child", beforeStatus: "retired" },
    { afterChild: true, outcome: "written" },
  ],
  [
    { action: "reopen", beforeStatus: "retired", outcome: "refused" },
    { afterRevision: 3, afterStatus: "active", outcome: "written" },
  ],
  [
    { action: "delete", beforeChild: false, beforeStatus: "active" },
    { afterRevision: 0, afterStatus: "absent", outcome: "written" },
  ],
  [
    { action: "retire", beforeStatus: "active", beforeStock: 1 },
    { afterRevision: 2, afterStatus: "retired", outcome: "written" },
  ],
  [
    { action: "putaway", beforeStatus: "retired" },
    { afterStock: 1, outcome: "written" },
  ],
] as const;
/* jscpd:ignore-end */

/** The command of one fact and the location that it met. */
const caseOf = (fact: DecodedRecord): string =>
  [
    fact.beforeStatus,
    fact.beforeChild ? "child" : `stock-${fact.beforeStock}`,
    fact.action,
    fact.requestRevision === fact.beforeRevision ||
    fact.requestRevision === 0 ||
    fact.beforeStatus === "absent"
      ? "current"
      : "old",
  ].join(" ");

/** Each case that the facts must hold. A retired location holds no child. */
const WANTED = [
  ...STATUSES.flatMap((status) =>
    (status === "retired" ? ["stock-0"] : ["stock-0", "child"]).flatMap(
      (child) => [
        ...[...EVENTS, "save"].flatMap((action) =>
          ["current", "old"].map(
            (age) => `${status} ${child} ${action} ${age}`,
          ),
        ),
        ...["delete", "add_child", "move_in"].map(
          (action) => `${status} ${child} ${action} current`,
        ),
        ...(child === "child" ? [`${status} child remove_child current`] : []),
      ],
    ),
  ),
  ...[...EVENTS, "save", "delete"].map(
    (action) => `absent stock-0 ${action} current`,
  ),
  "active stock-0 putaway current",
  "active stock-1 putaway current",
  "active stock-1 retire current",
  "active stock-1 remove_item current",
  "active stock-2 retire current",
  "active stock-2 remove_item current",
  "retired stock-0 putaway current",
  "absent stock-0 putaway current",
];

const holds = (
  fact: DecodedRecord,
  values: Readonly<Record<string, unknown>>,
) => Object.entries(values).every(([key, value]) => fact[key] === value);

describe("stock location command evidence", () => {
  beforeAll(async () => {
    setClean(commands(await data()));
  });

  it("observes each command once against each status, child state, and revision age", () => {
    expect(clean().map(caseOf).toSorted()).toEqual(WANTED.toSorted());
  });

  it("observes each verdict that the model rules name", () => {
    expect(
      Object.fromEntries(
        Object.keys(OUTCOMES).map((outcome) => [
          outcome,
          clean().filter((fact) => fact.outcome === outcome).length,
        ]),
      ),
    ).toEqual(OUTCOMES);
    expect(clean()).toHaveLength(WANTED.length);
  });

  it("keeps a quarantine when an old page sends Open again", () => {
    expect(clean().filter((fact) => holds(fact, CONTROLS[0][0]))).toEqual([
      {
        action: "reopen",
        afterChild: false,
        afterRevision: 3,
        afterStatus: "quarantine",
        afterStock: 0,
        beforeChild: false,
        beforeRevision: 3,
        beforeStatus: "quarantine",
        beforeStock: 0,
        outcome: "stale",
        requestRevision: 2,
      },
    ]);
  });

  it("keeps the second stock item after the first leaves", () => {
    const afterRemove = clean().find(
      (fact) => fact.action === "remove_item" && fact.beforeStock === 2,
    );
    const retire = clean().find(
      (fact) =>
        fact.action === "retire" &&
        fact.beforeStock === afterRemove?.afterStock,
    );
    expect([
      afterRemove?.afterStock,
      retire?.outcome,
      retire?.afterStatus,
    ]).toEqual([1, "not_empty", "active"]);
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
      CONTROLS.map(([victim, change]) => [
        { ...clean().find((fact) => holds(fact, victim)), ...change },
      ]),
    );
  });
});
