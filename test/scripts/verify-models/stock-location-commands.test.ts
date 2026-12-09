import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  type CommandFact,
  describeCommandEvidence,
  holds,
} from "./stock-command-evidence.ts";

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
const caseOf = (fact: CommandFact): string =>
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

describeCommandEvidence(
  "stock location",
  "StockLocationCommands",
  { caseOf, controls: CONTROLS, outcomes: OUTCOMES, wanted: WANTED },
  (clean) => {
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
  },
);
