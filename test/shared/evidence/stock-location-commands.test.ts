// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { isOneOf, sortStrings } from "#fp";
import { observeLocationCommands } from "./fixtures/stock-location-commands.ts";
import {
  type Attempt,
  commandCase,
  expectCommand,
} from "./stock-command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const statuses = ["active", "full", "quarantine", "maintenance", "retired"];
const moves = {
  mark_full: ["full", "active"],
  quarantine: ["quarantine", "active", "full", "maintenance"],
  reopen: ["active", "full", "quarantine", "maintenance"],
  retire: ["retired", "active", "quarantine", "maintenance"],
  start_maintenance: ["maintenance", "active", "full", "quarantine"],
} as const;
/* jscpd:ignore-end */

const versioned = [...Object.keys(moves), "save"];
const withChild = "child-1-stock-0";
const wanted = [
  ...statuses.flatMap((status) =>
    (status === "retired" ? ["stock-0"] : ["stock-0", withChild]).flatMap(
      (child) => [
        ...versioned.flatMap((action) =>
          ["current", "old"].map(
            (age) => `${status} ${child} ${action} ${age}`,
          ),
        ),
        ...["delete", "add_child", "move_in"].map(
          (action) => `${status} ${child} ${action} current`,
        ),
        ...(child === withChild
          ? [`${status} ${child} remove_child current`]
          : []),
      ],
    ),
  ),
  ...[...versioned, "delete"].map(
    (action) => `absent stock-0 ${action} current`,
  ),
  ...[...statuses, "absent"].map(
    (status) => `${status} stock-0 putaway current`,
  ),
  "active stock-1 putaway current",
  "active stock-1 retire current",
  "active stock-1 remove_item current",
  "active stock-2 retire current",
  "active stock-2 remove_item current",
];

type LocationAttempt = Attempt<{
  children: number;
  status: string;
  stock: number;
}>;

const addsChild = isOneOf(["add_child", "move_in"]);
const mustBeEmpty = isOneOf(["absent", "retired"]);

const locationRefusal = ({ action, before }: LocationAttempt) => {
  const { children, status, stock } = before;
  if (action === "putaway" && status !== "active") return "location_closed";
  if (action === "retire" && children + stock > 0) return "not_empty";
  if (status === "retired" && addsChild(action)) return "parent_closed";
  return null;
};

const written = ({ action, before: { children, stock } }: LocationAttempt) => {
  switch (action) {
    case "add_child":
    case "move_in":
      return { children: children + 1 };
    case "remove_child":
      return { children: children - 1 };
    case "putaway":
      return { stock: stock + 1 };
    case "remove_item":
      return { stock: stock - 1 };
    default:
      return {};
  }
};

it("checks location revisions and all children and stock across each status and refusal", async () => {
  const attempts = await observeLocationCommands();
  const cases = attempts.map((attempt) => {
    const { children, stock } = attempt.before;
    const prefix = children === 0 ? "" : `child-${children}-`;
    return commandCase(attempt, `${prefix}stock-${stock}`);
  });
  expect(sortStrings(cases)).toEqual(sortStrings(wanted));
  for (const attempt of attempts) {
    expectCommand(attempt, moves, "active", locationRefusal(attempt), () =>
      written(attempt),
    );
    for (const row of [attempt.before, attempt.after]) {
      if (mustBeEmpty(row.status)) {
        expect([row.children, row.stock]).toEqual([0, 0]);
      }
    }
  }
});
