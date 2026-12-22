// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { isOneOf, sortStrings } from "#fp";
import { observeItemCommands } from "./fixtures/stock-item-commands.ts";
import {
  type Attempt,
  commandCase,
  expectCommand,
} from "./stock-command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const statuses = [
  "available",
  "checked_out",
  "in_transit",
  "maintenance",
  "damaged",
  "missing",
  "retired",
];
const moves = {
  arrive: ["available", "in_transit"],
  check_in: ["available", "checked_out", "missing"],
  check_out: ["checked_out", "available"],
  dispatch_transfer: ["in_transit", "available"],
  finish_maintenance: ["available", "maintenance"],
  report_damaged: [
    "damaged",
    "available",
    "checked_out",
    "in_transit",
    "maintenance",
  ],
  report_missing: [
    "missing",
    "available",
    "checked_out",
    "in_transit",
    "maintenance",
  ],
  retire: ["retired", "available", "maintenance", "damaged", "missing"],
  start_maintenance: ["maintenance", "available", "checked_out", "damaged"],
} as const;
/* jscpd:ignore-end */

const versioned = [...Object.keys(moves), "save", "move"];
const wanted = [
  ...statuses.flatMap((status) => [
    ...versioned.flatMap((action) =>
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
  ...[...versioned, "delete", "attach"].map(
    (action) => `absent free ${action} current`,
  ),
];

type ItemAttempt = Attempt<{
  history: readonly unknown[];
  linked: boolean;
  location: string;
  status: string;
}>;

const movable = isOneOf(["available", "maintenance", "damaged"]);

const itemRefusal = ({ action, before: { linked, status } }: ItemAttempt) => {
  if (action === "move" && !movable(status)) return "not_movable";
  if (action === "retire" && linked) return "has_kit_links";
  if (action === "attach" && status === "retired") return "parent_retired";
  if (action === "attach" && linked) return "accessory_already_attached";
  return null;
};

const statusChange = (from: string, to: string) => ({
  from,
  fromLocation: "none",
  kind: "status_change",
  to,
  toLocation: "none",
});

const written = ({ action, before, name }: ItemAttempt, target?: string) => {
  const { history, status } = before;
  if (target) return { history: [statusChange(status, target), ...history] };
  if (action === "move") {
    const location = `M${name.slice(1)}`;
    const movement = {
      from: status,
      fromLocation: before.location,
      kind: "move",
      to: status,
      toLocation: location,
    };
    return { history: [movement, ...history], location };
  }
  if (action === "delete")
    return { history: [], linked: false, location: "none" };
  if (action === "attach" || action === "detach")
    return { linked: action === "attach" };
  return {};
};

it("checks each item command against its page, kit links and complete movement history", async () => {
  const attempts = await observeItemCommands();
  const cases = attempts.map((attempt) =>
    commandCase(attempt, attempt.before.linked ? "linked" : "free"),
  );
  expect(sortStrings(cases)).toEqual(sortStrings(wanted));
  for (const attempt of attempts) {
    const { before, name } = attempt;
    const home = `S${name.slice(1)}`;
    const receipt = {
      from: null,
      fromLocation: "none",
      kind: "receive",
      to: "available",
      toLocation: home,
    };
    const absent = before.status === "absent";
    const history =
      before.status === "available"
        ? [receipt]
        : [statusChange("available", before.status), receipt];
    expect(before.history).toEqual(absent ? [] : history);
    expect(before.location).toBe(absent ? "none" : home);
    expectCommand(attempt, moves, "available", itemRefusal(attempt), (target) =>
      written(attempt, target),
    );
  }
});
