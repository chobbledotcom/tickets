/** The docs of a record whose route descriptions follow the common wording. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { recordDocsFor } from "#shared/admin-api-example/endpoint-doc.ts";
import { OPEN_ACCESS } from "#test/shared/admin-api-example/helpers.ts";

const HOLIDAY_PARTS = {
  createBody: {
    end_date: "2026-12-26",
    name: "Item",
    start_date: "2026-12-24",
  },
  example: {
    end_date: "2026-12-26",
    id: 1,
    name: "Item",
    start_date: "2026-12-24",
  },
  updateBody: {},
};

const STATUS_PARTS = {
  createBody: { name: "Item" },
  example: { id: 1, name: "Item" },
  updateBody: {},
};

const GROUP_PARTS = {
  createBody: { name: "Item" },
  example: { id: 1, is_package: false, name: "Item" },
  updateBody: {},
};

const descriptionsOf = (
  ...args: Parameters<ReturnType<typeof recordDocsFor>>
): string[] =>
  recordDocsFor(OPEN_ACCESS)(...args).map((endpoint) => endpoint.description);

describe("record docs", () => {
  it("a record every admin can call names no caller", () => {
    expect(descriptionsOf("holidays", "a holiday", HOLIDAY_PARTS)).toEqual([
      "List all holidays",
      "Get a holiday by ID",
      "Create a holiday",
      "Update a holiday (all fields optional)",
      "Delete a holiday (requires name confirmation)",
    ]);
  });

  it("an owner-only record names the owner, and a path of two words reads as two words", () => {
    expect(
      descriptionsOf(
        "attendee-statuses",
        "an attendee status",
        STATUS_PARTS,
        "owner",
      ),
    ).toEqual([
      "List all attendee statuses (owner only)",
      "Get an attendee status by ID (owner only)",
      "Create an attendee status (owner only)",
      "Update an attendee status (owner only, all fields optional)",
      "Delete an attendee status (owner only, requires name confirmation)",
    ]);
  });

  it("the routes are the routes of the resource the path names", () => {
    const routes = recordDocsFor(OPEN_ACCESS)(
      "groups",
      "a group",
      GROUP_PARTS,
    ).map((endpoint) => `${endpoint.method} ${endpoint.path}`);

    expect(routes).toEqual([
      "GET /api/admin/groups",
      "GET /api/admin/groups/:groupId",
      "POST /api/admin/groups",
      "PUT /api/admin/groups/:groupId",
      "DELETE /api/admin/groups/:groupId",
    ]);
  });
});
