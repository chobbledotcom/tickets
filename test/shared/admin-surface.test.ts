import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  parseEnabledFeatures,
  type SiteFeature,
  type SiteFeatures,
} from "#shared/admin-features.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import {
  ADMIN_SURFACE,
  adminDestination,
  adminDestinationAllowed,
  adminDestinationAt,
  adminPageAudience,
  adminPath,
  adminPattern,
  adminRecordPath,
  afterSavePath,
  oneServedPath,
} from "#shared/admin-surface.ts";
import type { AdminLevel } from "#types";

const surfaceCtx = (
  adminLevel: AdminLevel,
  isReadOnly: boolean,
  ...on: readonly SiteFeature[]
): AdminSurfaceContext => ({
  adminLevel,
  features: {
    ...parseEnabledFeatures(""),
    builder: false,
    domains: false,
    storage: false,
    support: false,
    ...Object.fromEntries(on.map((key) => [key, true])),
  } as SiteFeatures,
  isReadOnly,
});

describe("the pattern a route declares", () => {
  it("is the one the surface holds, for every route", () => {
    // adminPattern names the literal its declaration wrote, which the fold
    // cannot carry through as a type. This reads all of them back, so the
    // name and the value can never drift apart unnoticed.
    const wrong = Object.entries(ADMIN_SURFACE.destinations)
      .filter(
        ([id, destination]) =>
          adminPattern(id as AdminDestinationId) !== destination.pattern,
      )
      .map(([id]) => id);
    expect(wrong).toEqual([]);
  });

  it("says which id was never declared", () => {
    // Reached only past the types, which is how a page definition naming a
    // route that does not exist shows itself.
    expect(() => adminPattern("nowhere" as AdminDestinationId)).toThrow(
      'No admin route is declared as "nowhere"',
    );
  });

  it("refuses to mint a record URL for a route taking two parameters", () => {
    // An entity page names the route it serves, so a route that needs a
    // second value cannot be one, and saying so at the page definition beats
    // minting a URL with a parameter still in it.
    expect(() => adminRecordPath("answerEdit", 7)).toThrow(
      'Admin route "answerEdit" does not address one record',
    );
  });

  it("refuses to mint a record URL for a route taking none", () => {
    // A collection's own path names no record either, and quietly returning
    // it would send every record to the same page.
    expect(() => adminRecordPath("holidays", 7)).toThrow(
      'Admin route "holidays" does not address one record',
    );
  });

  it("mints a record URL whatever the route calls its parameter", () => {
    expect(adminRecordPath("attendee", 7)).toBe("/admin/attendees/7");
    expect(adminRecordPath("holiday", 7)).toBe("/admin/holidays/7");
  });

  it("says which path has no route", () => {
    expect(() => adminDestinationAt("/admin/nowhere")).toThrow(
      'No admin route is declared at "/admin/nowhere"',
    );
  });

  it("keeps the parameters the route takes", () => {
    expect(adminPattern("holiday")).toBe("/admin/holidays/:id");
    expect(adminPattern("holidays")).toBe("/admin/holidays");
  });
});

describe("admin surface paths", () => {
  it("fills every named route parameter", () => {
    expect(adminPath("answerEdit", { answerId: 9, id: 42 })).toBe(
      "/admin/questions/42/answers/9/edit",
    );
  });

  it("allows write forms only for their audience while writable and feature-enabled", () => {
    expect(
      adminDestinationAllowed(
        "modifierEdit",
        surfaceCtx("manager", false, "modifiers"),
      ),
    ).toBe(true);
    expect(
      adminDestinationAllowed("modifierEdit", surfaceCtx("manager", false)),
    ).toBe(false);
    expect(
      adminDestinationAllowed(
        "modifierEdit",
        surfaceCtx("editor", false, "modifiers"),
      ),
    ).toBe(false);
    expect(
      adminDestinationAllowed(
        "modifierEdit",
        surfaceCtx("owner", true, "modifiers"),
      ),
    ).toBe(false);
  });

  it("allows view routes in read-only mode when their features are enabled", () => {
    expect(
      adminDestinationAllowed(
        "modifiers",
        surfaceCtx("manager", true, "modifiers"),
      ),
    ).toBe(true);
    expect(
      adminDestinationAllowed("modifiers", surfaceCtx("manager", true)),
    ).toBe(false);
  });

  it("requires every composed feature on a multi-feature destination", () => {
    expect(
      adminDestinationAllowed(
        "stockItemAttributes",
        surfaceCtx("manager", false, "warehouse"),
      ),
    ).toBe(false);
    expect(
      adminDestinationAllowed(
        "stockItemAttributes",
        surfaceCtx("manager", false, "warehouse", "attributes"),
      ),
    ).toBe(true);
  });

  it("takes each route's intent from the group it is declared in", () => {
    expect(adminDestination("modifiers").intent).toBe("view");
    expect(adminDestination("modifierEdit").intent).toBe("write-form");
  });

  it("gives every route the audience its area declares", () => {
    // A create route states no role of its own, so it takes its area's role.
    // audience — the same one the handler enforces.
    expect(adminDestination("questionNew").audience).toEqual(["owner"]);
    expect(adminDestination("holidays").audience).toEqual(["owner"]);
  });
});

describe("generated CRUD save paths", () => {
  it("uses the collection list when the POST route has no override", () => {
    expect(afterSavePath(adminDestination("modifiers"), "modifiers", 3)).toBe(
      "/admin/modifiers",
    );
    expect(
      afterSavePath(adminDestination("modifierEdit"), "modifiers", 3),
    ).toBe("/admin/modifiers");
    expect(afterSavePath(adminDestination("statuses"), "statuses", 3)).toBe(
      "/admin/settings/statuses",
    );
  });

  it("uses record overrides on the create and edit POST routes", () => {
    expect(afterSavePath(adminDestination("groups"), "groups", 7)).toBe(
      "/admin/groups/7",
    );
    expect(afterSavePath(adminDestination("groupEdit"), "groups", 7)).toBe(
      "/admin/groups/7",
    );
    expect(afterSavePath(adminDestination("statusEdit"), "statuses", 9)).toBe(
      "/admin/settings/statuses/9",
    );
  });
});

describe("the roles that reach a record's page", () => {
  it("include the roles of the page itself and of the routes beneath it", () => {
    expect(adminPageAudience(adminDestination("holiday"))).toEqual(["owner"]);
  });
});

/** The path that each pattern serves, by pattern. */
const servedPaths = (patterns: string[]) =>
  Object.fromEntries(
    patterns.map((pattern) => [pattern, oneServedPath(pattern)]),
  );

describe("one served path", () => {
  it("gives a numeric parameter an id and any other parameter a word", () => {
    expect(
      servedPaths([
        "/admin/holidays/:id",
        "/admin/attendees/:attendeeId/note/:noteId",
        "/admin/backup/download/:filename",
        "/admin/ledger/:type/:ref",
      ]),
    ).toEqual({
      "/admin/attendees/:attendeeId/note/:noteId": "/admin/attendees/1/note/1",
      "/admin/backup/download/:filename": "/admin/backup/download/value",
      "/admin/holidays/:id": "/admin/holidays/1",
      "/admin/ledger/:type/:ref": "/admin/ledger/value/value",
    });
  });

  it("drops a trailing slash", () => {
    expect(servedPaths(["/admin/", "/admin/holidays"])).toEqual({
      "/admin/": "/admin",
      "/admin/holidays": "/admin/holidays",
    });
  });
});
