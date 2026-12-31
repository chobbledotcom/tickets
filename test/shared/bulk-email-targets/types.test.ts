/** Direct tests for the shared lockups in the target types module. */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  AUDIENCES,
  BULK_COMPOSE_COPY,
  BulkEmailTargetSchema,
  fixedControl,
  rawFieldReaders,
} from "#shared/bulk-email-targets/types.ts";
import { FormParams } from "#shared/forms/data.ts";
import { caseRecords } from "#test-utils/case-table.ts";

describe("the bulk-email target types module", () => {
  it("fixedControl round-trips one pre-chosen field value", () => {
    expect(fixedControl("attendee", "token-1")).toEqual({
      fields: [["attendee", "token-1"]],
      mode: "fixed",
    });
  });

  it("rawFieldReaders skips a blank value and parses a claimed one", () => {
    const { fromForm, fromQuery } = rawFieldReaders(
      (raw: string) => ({ kind: "attendee", token: raw }),
      { form: "attendee", query: "attendee_id" },
    );
    const attendee = { kind: "attendee", token: "token-1" };
    expect(fromForm(new FormParams([["attendee", ""]]))).toBe(undefined);
    expect(fromQuery(new URLSearchParams([["attendee_id", ""]]))).toBe(
      undefined,
    );
    expect(fromForm(new FormParams([["attendee", "token-1"]]))).toEqual(
      attendee,
    );
    expect(
      fromQuery(new URLSearchParams([["attendee_id", "token-1"]])),
    ).toEqual(attendee);
  });

  it("the bulk compose copy carries a heading and an intro", () => {
    expect(BULK_COMPOSE_COPY.heading).toBe("Send a bulk email");
    assertStringIncludes(BULK_COMPOSE_COPY.intro, "Choose who receives it");
  });

  it("each audience names itself and who it covers", () => {
    const expected = caseRecords(["description", "id", "label"], {
      active: [
        "Everyone booked onto a listing that is currently active.",
        "active",
        "Active listing attendees",
      ],
      all: [
        "Everyone who has ever registered, across every listing.",
        "all",
        "All attendees",
      ],
      upcoming: [
        "Everyone booked onto an active listing that has not happened yet.",
        "upcoming",
        "Upcoming listing attendees",
      ],
    });
    // The display order is the source's own; this pins each record's fields.
    expect(AUDIENCES.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(
      expected,
    );
  });

  it("the target schema names each kind a target can have", () => {
    // A blanked kind literal widens the variant: a target of that kind no
    // longer parses, so a stored draft would read as invalid.
    expect(
      v.is(BulkEmailTargetSchema, { audience: "active", kind: "audience" }),
    ).toBe(true);
    expect(v.is(BulkEmailTargetSchema, { kind: "listing", listingId: 1 })).toBe(
      true,
    );
    expect(
      v.is(BulkEmailTargetSchema, {
        day: "2026-01-01",
        kind: "listing-day",
        listingId: 1,
      }),
    ).toBe(true);
    expect(
      v.is(BulkEmailTargetSchema, { kind: "attendee", token: "token-1" }),
    ).toBe(true);
    expect(v.is(BulkEmailTargetSchema, { kind: "" })).toBe(false);
  });
});
