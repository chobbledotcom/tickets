import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  type CommandFact,
  describeCommandEvidence,
  holds,
} from "./stock-command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const EVENTS = [
  "reserve",
  "release",
  "check_out",
  "check_in",
  "dispatch_transfer",
  "arrive",
  "start_maintenance",
  "finish_maintenance",
  "report_damaged",
  "report_missing",
  "retire",
];
const STATUSES = [
  "available",
  "reserved",
  "checked_out",
  "in_transit",
  "maintenance",
  "damaged",
  "missing",
  "retired",
];

/** The count of facts for each outcome. Each outcome must have a fact. */
const OUTCOMES = {
  not_retired: 7,
  notFound: 13,
  refused: 61,
  stale: 96,
  written: 36,
};

/** Each negative control, with the fact that it changes. */
const CONTROLS = [
  [
    { action: "check_in", beforeStatus: "missing", outcome: "stale" },
    {
      afterNewestFrom: "missing",
      afterNewestTo: "available",
      afterRevision: 4,
      afterRows: 3,
      afterStatus: "available",
      outcome: "written",
    },
  ],
  [
    { action: "release", beforeStatus: "retired", outcome: "refused" },
    {
      afterNewestFrom: "retired",
      afterNewestTo: "available",
      afterRevision: 3,
      afterRows: 3,
      afterStatus: "available",
      outcome: "written",
    },
  ],
  [
    { action: "delete", beforeStatus: "available" },
    {
      afterNewestFrom: "none",
      afterNewestTo: "none",
      afterRevision: 0,
      afterRows: 0,
      afterStatus: "absent",
      outcome: "written",
    },
  ],
  [
    { action: "check_out", beforeStatus: "available", outcome: "written" },
    { afterNewestFrom: "none", afterRows: 1 },
  ],
  [{ action: "delete", beforeStatus: "absent" }, { outcome: "failed" }],
] as const;
/* jscpd:ignore-end */

/** The command of one fact and the item that it met. */
const caseOf = (fact: CommandFact): string =>
  [
    fact.beforeStatus,
    fact.action,
    fact.requestRevision === fact.beforeRevision ||
    fact.requestRevision === 0 ||
    fact.beforeStatus === "absent"
      ? "current"
      : "old",
  ].join(" ");

/** Each case that the facts must hold. */
const WANTED = [
  ...STATUSES.flatMap((status) => [
    ...[...EVENTS, "save"].flatMap((action) =>
      ["current", "old"].map((age) => `${status} ${action} ${age}`),
    ),
    `${status} delete current`,
  ]),
  ...[...EVENTS, "save", "delete"].map((action) => `absent ${action} current`),
];

describeCommandEvidence(
  "stock item",
  "StockItemCommands",
  { caseOf, controls: CONTROLS, outcomes: OUTCOMES, wanted: WANTED },
  (clean) => {
    it("keeps a Missing item when an old page sends Check in", () => {
      expect(clean().filter((fact) => holds(fact, CONTROLS[0][0]))).toEqual([
        {
          action: "check_in",
          afterNewestFrom: "available",
          afterNewestTo: "missing",
          afterRevision: 3,
          afterRows: 2,
          afterStatus: "missing",
          beforeNewestFrom: "available",
          beforeNewestTo: "missing",
          beforeRevision: 3,
          beforeRows: 2,
          beforeStatus: "missing",
          outcome: "stale",
          requestRevision: 2,
        },
      ]);
    });

    it("removes the history with a retired item", () => {
      expect(
        clean()
          .filter((fact) =>
            holds(fact, { action: "delete", outcome: "written" }),
          )
          .map((fact) => [fact.beforeStatus, fact.beforeRows, fact.afterRows]),
      ).toEqual([["retired", 2, 0]]);
    });
  },
);
