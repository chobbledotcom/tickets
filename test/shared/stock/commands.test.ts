import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { FormParams } from "#shared/form-data.ts";
import {
  planStockLocationTransition,
  STOCK_LOCATION_FAILURE_STATUS,
} from "#shared/stock/commands.ts";
import { STOCK_LOCATION_MACHINE } from "#shared/stock/machines.ts";
import { formRevisionOrNull, RevisionSchema } from "#shared/stock/revision.ts";

/* jscpd:ignore-start -- static data, not code */
/** The HTTP status of each reason. This table is independent of the
 *  production table. A wrong input is 400, a state that refuses is 409. */
const EXPECTED_STATUS = {
  child_rank: 400,
  code_invalid: 400,
  not_empty: 409,
  not_retired: 409,
  notFound: 404,
  parent_closed: 409,
  parent_inside: 400,
  parent_missing: 400,
  parent_rank: 400,
  path_taken: 400,
  refused: 409,
  stale: 409,
};

/** A stored state, a command, and the plan or the refusal. */
const PLANS = [
  [
    ["active", 3],
    ["mark_full", 3],
    { blockedByContents: null, changes: { revision: 4, status: "full" } },
  ],
  [
    ["active", 1],
    ["retire", 1],
    {
      blockedByContents: "not_empty",
      changes: { revision: 2, status: "retired" },
    },
  ],
  [["active", 3], ["mark_full", 2], "stale"],
  [["active", 3], ["mark_full", 4], "stale"],
  [["retired", 3], ["reopen", 3], "refused"],
  [["retired", 3], ["reopen", 2], "stale"],
] as const;

/** The text that a form sends for its revision, and the number that it reads. */
const FORM_REVISIONS = [
  ["7", 7],
  ["", null],
  ["1.5", null],
  ["old", null],
] as const;
/* jscpd:ignore-end */

const NO_REVISION = "revision must be a positive whole number";

const formOf = (fields: Record<string, string>): FormParams =>
  new FormParams(new URLSearchParams(fields));

describe("stock location commands", () => {
  it("gives each reason its HTTP status", () => {
    expect(STOCK_LOCATION_FAILURE_STATUS).toEqual(EXPECTED_STATUS);
  });

  it("plans a write against the live revision, and refuses the rest", () => {
    const plans = PLANS.map(([[status, revision], [event, sent]]) => {
      const plan = planStockLocationTransition(
        { revision, status },
        { event, revision: sent },
      );
      return plan.ok ? plan.value : plan.error;
    });
    expect(plans).toEqual(PLANS.map(([, , expected]) => expected));
  });

  it("names the rule of a revision that is no whole number of 1 or more", () => {
    const messages = [0, 1.5, "1"].map(
      (revision) => v.safeParse(RevisionSchema, revision).issues?.[0].message,
    );
    expect(messages).toEqual([NO_REVISION, NO_REVISION, NO_REVISION]);
    expect(v.parse(RevisionSchema, 1)).toBe(1);
  });

  it("reads the revision of a form as a whole number, or as null", () => {
    expect(
      FORM_REVISIONS.map(([revision]) =>
        formRevisionOrNull(formOf({ revision })),
      ),
    ).toEqual(FORM_REVISIONS.map(([, read]) => read));
  });

  it("reads a status form, and refuses one with no event or an old shape", () => {
    const read = (fields: Record<string, string>) => {
      const parsed = STOCK_LOCATION_MACHINE.readForm(formOf(fields));
      return parsed.success ? parsed.output : null;
    };
    expect([
      read({ event: "retire", revision: "2" }),
      read({ event: "close", revision: "2" }),
      read({ event: "retire", revision: "0" }),
      read({ event: "retire" }),
    ]).toEqual([{ event: "retire", revision: 2 }, null, null, null]);
  });
});
