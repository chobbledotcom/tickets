import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  type CommandFact,
  describeCommandEvidence,
  holds,
} from "./command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const EVENTS = [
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
  accessory_already_attached: 4,
  has_active_allocations: 2,
  has_kit_links: 4,
  not_movable: 4,
  not_retired: 7,
  notFound: 13,
  parent_retired: 1,
  refused: 46,
  stale: 88,
  written: 48,
};

/** Each negative control, with the fact that it changes. */
const CONTROLS = [
  [
    { action: "check_in", beforeStatus: "missing", outcome: "stale" },
    {
      afterNewestFrom: "missing",
      afterNewestFromLocation: "none",
      afterNewestKind: "status_change",
      afterNewestTo: "available",
      afterNewestToLocation: "none",
      afterRevision: 4,
      afterRows: 3,
      afterStatus: "available",
      outcome: "written",
    },
  ],
  [
    { action: "check_in", beforeStatus: "retired", outcome: "refused" },
    {
      afterNewestFrom: "retired",
      afterNewestFromLocation: "none",
      afterNewestKind: "status_change",
      afterNewestTo: "available",
      afterNewestToLocation: "none",
      afterRevision: 3,
      afterRows: 3,
      afterStatus: "available",
      outcome: "written",
    },
  ],
  [
    { action: "delete", beforeStatus: "available" },
    {
      afterLocation: "none",
      afterNewestFrom: "none",
      afterNewestFromLocation: "none",
      afterNewestKind: "none",
      afterNewestTo: "none",
      afterNewestToLocation: "none",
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
  [
    { action: "move", beforeStatus: "checked_out", outcome: "not_movable" },
    {
      afterLocation: "elsewhere",
      afterNewestFrom: "checked_out",
      afterNewestFromLocation: "S66",
      afterNewestKind: "move",
      afterNewestTo: "checked_out",
      afterNewestToLocation: "elsewhere",
      afterRevision: 3,
      afterRows: 3,
      outcome: "written",
    },
  ],
  [
    { action: "move", beforeStatus: "available", outcome: "written" },
    {
      afterNewestFrom: "none",
      afterNewestFromLocation: "none",
      afterNewestKind: "receive",
      afterNewestTo: "available",
      afterNewestToLocation: "S20",
      afterRows: 1,
    },
  ],
  [
    {
      action: "retire",
      beforeLinked: true,
      beforeStatus: "available",
      outcome: "has_kit_links",
    },
    {
      afterNewestFrom: "available",
      afterNewestFromLocation: "none",
      afterNewestKind: "status_change",
      afterNewestTo: "retired",
      afterNewestToLocation: "none",
      afterRevision: 2,
      afterRows: 2,
      afterStatus: "retired",
      outcome: "written",
    },
  ],
  [{ action: "delete", beforeStatus: "absent" }, { outcome: "failed" }],
] as const;
/* jscpd:ignore-end */

/** The command of one fact and the item that it met. */
const caseOf = (fact: CommandFact): string =>
  [
    fact.beforeStatus,
    fact.beforeLinked === true ? "linked" : "free",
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
    ...[...EVENTS, "save", "move"].flatMap((action) =>
      ["current", "old"].map((age) => `${status} free ${action} ${age}`),
    ),
    `${status} free delete current`,
    `${status} free attach current`,
  ]),
  ...["available", "maintenance", "damaged", "missing"].flatMap((status) =>
    ["retire", "attach", "detach"].map(
      (action) => `${status} linked ${action} current`,
    ),
  ),
  ...[...EVENTS, "save", "move", "delete", "attach"].map(
    (action) => `absent free ${action} current`,
  ),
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
          afterLinked: false,
          afterLocation: "S141",
          afterNewestFrom: "available",
          afterNewestFromLocation: "none",
          afterNewestKind: "status_change",
          afterNewestTo: "missing",
          afterNewestToLocation: "none",
          afterRevision: 3,
          afterRows: 2,
          afterStatus: "missing",
          beforeLinked: false,
          beforeLocation: "S141",
          beforeNewestFrom: "available",
          beforeNewestFromLocation: "none",
          beforeNewestKind: "status_change",
          beforeNewestTo: "missing",
          beforeNewestToLocation: "none",
          beforeRevision: 3,
          beforeRows: 2,
          beforeStatus: "missing",
          outcome: "stale",
          requestRevision: 2,
        },
      ]);
    });

    it("keeps the order reservation on a direct checkout or dispatch", () => {
      expect(
        clean()
          .filter((fact) => fact.outcome === "has_active_allocations")
          .map((fact) => [
            fact.action,
            fact.beforeStatus,
            fact.afterStatus,
            fact.afterRows,
          ]),
      ).toEqual([
        ["check_out", "reserved", "reserved", 2],
        ["dispatch_transfer", "reserved", "reserved", 2],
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
