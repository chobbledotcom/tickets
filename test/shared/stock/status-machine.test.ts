/** The shared shape of the stock machines, on a small machine of a door:
 *  Open, Shut, and Scrapped. Only a Shut door locks, and only a Scrapped
 *  door can be deleted. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { FormParams } from "#shared/forms/data.ts";
import {
  SHARED_STOCK_FAILURE_STATUS,
  statusMachine,
} from "#shared/stock/status-machine.ts";

/* jscpd:ignore-start -- static data, not code */
const DOOR = statusMachine({
  atlasId: "doors",
  eventIds: ["shut", "open", "scrap"],
  facts: { deletable: false, locks: false },
  moves: {
    open: { shut: "shut" },
    scrapped: {},
    shut: { open: "open", scrap: "scrapped" },
  },
  start: "shut",
  statusFacts: {
    scrapped: { deletable: true },
    shut: { locks: true },
  },
  statusIds: ["open", "shut", "scrapped"],
  what: "door",
});

/** Each command against a Shut door at revision 4, with its plan. */
const PLANS = [
  ["open", 4, { ok: true, value: { revision: 5, status: "open" } }],
  ["scrap", 4, { ok: true, value: { revision: 5, status: "scrapped" } }],
  ["shut", 4, { error: "refused", ok: false }],
  ["open", 3, { error: "stale", ok: false }],
  ["shut", 3, { error: "stale", ok: false }],
  ["open", 5, { error: "stale", ok: false }],
] as const;

/** Each form, with the command that the machine reads from it. */
const FORMS = [
  [
    { event: "scrap", revision: "2" },
    { event: "scrap", revision: 2 },
  ],
  [{ event: "lock", revision: "2" }, null],
  [{ event: "scrap", revision: "0" }, null],
  [{ event: "scrap" }, null],
  [{ revision: "2" }, null],
] as const;
/* jscpd:ignore-end */

describe("status machine", () => {
  it("plans the next revision and the target, and refuses an old revision first", () => {
    expect(
      PLANS.map(([event, revision]) =>
        DOOR.plan({ revision: 4, status: "shut" }, { event, revision }),
      ),
    ).toEqual(PLANS.map(([, , plan]) => plan));
  });

  it("gives the target of each declared move, and a refusal for each other cell", () => {
    expect([
      DOOR.moveOrRefusal("open", "shut"),
      DOOR.moveOrRefusal("open", "scrap"),
      DOOR.moveOrRefusal("scrapped", "open"),
    ]).toEqual(["shut", "refused", "refused"]);
  });

  it("offers the events of each status in declaration order", () => {
    expect(DOOR.StatusSchema.options.map(DOOR.eventsFrom)).toEqual([
      ["shut"],
      ["open", "scrap"],
      [],
    ]);
  });

  it("exposes the status picklist, start status, moves, and deletable statuses", () => {
    expect(SHARED_STOCK_FAILURE_STATUS).toEqual({
      not_retired: 409,
      notFound: 404,
      refused: 409,
      stale: 409,
    });
    expect([
      DOOR.StatusSchema.options,
      DOOR.start,
      DOOR.deletableStatuses,
      DOOR.moves,
    ]).toEqual([
      ["open", "shut", "scrapped"],
      "shut",
      ["scrapped"],
      {
        open: { shut: "shut" },
        scrapped: {},
        shut: { open: "open", scrap: "scrapped" },
      },
    ]);
  });

  it("reads a status form, and refuses one with no valid event or revision", () => {
    expect(
      FORMS.map(([fields]) => {
        const read = DOOR.readForm(new FormParams(new URLSearchParams(fields)));
        return read.success ? read.output : null;
      }),
    ).toEqual(FORMS.map(([, command]) => command));
  });

  it("names each event in the refusal of a body, and checks the revision", () => {
    const read = (body: unknown) => {
      const parsed = v.safeParse(DOOR.TransitionSchema, body);
      return parsed.success
        ? parsed.output
        : parsed.issues.map((issue) => issue.message);
    };
    expect(read({ event: "lock", revision: 1 })).toEqual([
      "event must be one of: shut, open, scrap",
    ]);
    expect(read({ event: "open", revision: 1 })).toEqual({
      event: "open",
      revision: 1,
    });
    expect(read({ event: "open", revision: 0 })).toHaveLength(1);
  });

  it("gives each status the default facts and the facts that it names", () => {
    expect(DOOR.nodes).toEqual([
      {
        deletable: false,
        id: "open",
        locks: false,
        reps: [{ state: { status: "open" }, tag: "stored" }],
      },
      {
        deletable: false,
        id: "shut",
        locks: true,
        reps: [{ state: { status: "shut" }, tag: "stored" }],
      },
      {
        deletable: true,
        id: "scrapped",
        locks: false,
        reps: [{ state: { status: "scrapped" }, tag: "stored" }],
      },
    ]);
  });

  it("answers a question about a row from one fact of its status", () => {
    const locks = DOOR.where((node) => node.locks);
    expect(DOOR.statusesWhere((node) => node.locks)).toEqual(["shut"]);
    expect(
      DOOR.nodes.map(({ id }) => [
        locks({ status: id }),
        DOOR.deletable({ status: id }),
      ]),
    ).toEqual([
      [false, false],
      [true, false],
      [false, true],
    ]);
  });

  it("an owner fires each event, no event moves money, and a run follows the table", () => {
    expect(
      DOOR.events.map((event) => [
        event.id,
        event.actor,
        event.movesMoney,
        event.labelKey,
      ]),
    ).toEqual([
      ["shut", "owner", false, "schema.doors.edge.shut"],
      ["open", "owner", false, "schema.doors.edge.open"],
      ["scrap", "owner", false, "schema.doors.edge.scrap"],
    ]);
    const [shut, open] = DOOR.events;
    expect(shut!.run({ status: "open" })).toEqual({ status: "shut" });
    expect(() => open!.run({ status: "scrapped" })).toThrow(
      "A scrapped door refuses open",
    );
  });

  it("draws the machine with its facts and its declared start status", () => {
    const atlas = DOOR.atlas({
      facts: ["locks"],
      layouts: {
        open: { x: 1, y: 2 },
        scrapped: { x: 5, y: 6 },
        shut: { x: 3, y: 4 },
      },
    });
    expect(atlas.id).toBe("doors");
    expect(
      atlas.states.map((state) => [
        state.id,
        state.layout.x,
        state.start ?? false,
        state.facts,
        state.edges.map((edge) => edge.to),
      ]),
    ).toEqual([
      [
        "open",
        1,
        false,
        [{ labelKey: "schema.doors.fact.locks", value: "no" }],
        ["shut"],
      ],
      [
        "shut",
        3,
        true,
        [{ labelKey: "schema.doors.fact.locks", value: "yes" }],
        ["open", "scrapped"],
      ],
      [
        "scrapped",
        5,
        false,
        [{ labelKey: "schema.doors.fact.locks", value: "no" }],
        [],
      ],
    ]);
  });
});
