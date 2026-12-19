import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  adminLandingPathOrNull,
  adminNavigation,
  entityReturnPath,
  readOnlyGetRoutePatterns,
  readOnlyWriteRoutePatterns,
} from "#shared/admin-pages.ts";
import type {
  AdminDestinationDef,
  AdminSurfaceContext,
} from "#shared/admin-surface/definitions.ts";
import type { NavActive } from "#shared/admin-surface/faces.ts";
import { ADMIN_SURFACE } from "#shared/admin-surface.ts";
import { normalizePath } from "#shared/path.ts";
import type { NavNode } from "#shared/site-pages/types.ts";
import { surfaceCtx, withFeatures } from "#test-utils/admin-surface.ts";
import { type AdminLevel, ALL_ADMIN_LEVELS } from "#types";

const baseContext = surfaceCtx("owner", false);

const navigation = (active: NavActive, context: AdminSurfaceContext) =>
  adminNavigation(active, context, (key) => key);

const hrefOf = ({ href }: NavNode): string => href;

const rootPaths = (context: AdminSurfaceContext): string[] =>
  navigation("/admin/", context).root.map(hrefOf);

const submenuPaths = (route: string, context: AdminSurfaceContext): string[] =>
  navigation(route, context).levels.flatMap(({ nodes }) => nodes.map(hrefOf));

const activePaths = (
  active: NavActive,
  context: AdminSurfaceContext,
): string[] => {
  const { levels, root } = navigation(active, context);
  const visible = [...root, ...levels.flatMap(({ nodes }) => nodes)];
  return visible.filter((node) => node.active).map(hrefOf);
};

describe("admin navigation", () => {
  it("shows the Site section to editors only when Site is enabled", () => {
    const context: AdminSurfaceContext = {
      ...baseContext,
      adminLevel: "editor",
    };
    expect(rootPaths(context)).not.toContain("/admin/site");
    expect(rootPaths({ ...context, features: withFeatures("site") })).toContain(
      "/admin/site",
    );
  });

  it("applies per-link feature visibility", () => {
    expect(rootPaths(baseContext)).not.toContain("/admin/built-sites");
    const context: AdminSurfaceContext = {
      ...baseContext,
      features: withFeatures("builder", "support"),
    };
    expect(rootPaths(context)).toContain("/admin/built-sites");
    expect(submenuPaths("/admin/settings", context)).not.toContain(
      "/admin/built-sites",
    );
    expect(submenuPaths("/admin/guide", context)).toContain("/admin/support");
    assertArrayIncludes(
      submenuPaths("/admin/settings", {
        ...context,
        features: withFeatures("attributes", "builder", "questions", "support"),
      }),
      ["/admin/attributes", "/admin/questions"],
    );
  });

  it("shows the Invoices section only when Invoices is enabled", () => {
    expect(rootPaths(baseContext)).not.toContain("/admin/invoices");
    expect(
      rootPaths({ ...baseContext, features: withFeatures("invoices") }),
    ).toContain("/admin/invoices");
  });

  it("derives read-only blocks from destination intent", () => {
    assertArrayIncludes(readOnlyGetRoutePatterns(false), [
      "/admin/listing/new",
    ]);
    assert(!readOnlyGetRoutePatterns(false).includes("/admin/listings"));
    assert(
      !readOnlyGetRoutePatterns(false).includes(
        "/admin/listing/:listingId/attendee/:attendeeId/checkin",
      ),
    );
    assertArrayIncludes(readOnlyGetRoutePatterns(true), [
      "/admin/listing/:listingId/attendee/:attendeeId/checkin",
    ]);
  });

  it("keeps only the declared writes open, by mode", () => {
    // Update mode keeps sign-in and sign-out, and nothing else.
    expect(readOnlyWriteRoutePatterns(true)).toEqual([
      "/admin/login",
      "/admin/logout",
    ]);
    // Ordinary read-only mode also keeps the operations a working site
    // cannot pause.
    assertArrayIncludes(readOnlyWriteRoutePatterns(false), [
      "/admin/login",
      "/admin/support",
      "/admin/listing/:id/scan",
      "/admin/listing/:listingId/attendee/:attendeeId/checkin",
    ]);
  });
});

describe("entityReturnPath", () => {
  it("sends a reader to the record's own page", () => {
    expect(entityReturnPath("/admin/listings", 5)).toBe("/admin/listing/5");
    expect(entityReturnPath("/admin/groups", 7)).toBe("/admin/groups/7");
  });

  it("falls back to the list when a section has no record page", () => {
    expect(entityReturnPath("/admin/settings", 1)).toBe("/admin/settings");
  });
});

describe("links a section hides", () => {
  const ownerContext: AdminSurfaceContext = {
    ...baseContext,
    features: withFeatures("money"),
  };

  it("shows Money without an empty submenu", () => {
    const model = navigation("/admin/ledger", ownerContext);
    expect(activePaths("/admin/ledger", ownerContext)).toEqual([
      "/admin/ledger",
    ]);
    expect(model.levels).toEqual([]);
  });

  it("hides an add link while the site is read only, keeping the list link", () => {
    const disabled = { ...ownerContext, isReadOnly: true };
    expect(submenuPaths("/admin/listings", ownerContext)).toContain(
      "/admin/listing/new",
    );
    expect(navigation("/admin/listings", disabled).levels).toEqual([]);
    expect(activePaths("/admin/listings", disabled)).toEqual([
      "/admin/listings",
    ]);
  });

  it("hides a section the viewer's role cannot reach", () => {
    const editor = navigation("/admin/settings", {
      ...ownerContext,
      adminLevel: "editor",
    });
    expect(editor.root.map(hrefOf)).not.toContain("/admin/settings");
    expect(editor.levels).toEqual([]);
  });
});

describe("Settings collections", () => {
  const list = "/admin/questions";
  const add = "/admin/questions/new";
  const context: AdminSurfaceContext = {
    ...baseContext,
    features: withFeatures("questions"),
  };

  it("opens the Add submenu only on its collection and Add pages", () => {
    const collection = navigation(list, context);
    const settings = navigation("/admin/settings", context);
    expect(settings.levels.map(({ label }) => label)).toEqual(["nav.settings"]);
    expect(collection.levels.map(({ label }) => label)).toEqual([
      "nav.settings",
      "nav.sub.questions",
    ]);
    expect(collection.levels[1]?.nodes).toEqual([
      { active: false, href: add, label: "nav.sub.add", live: true },
    ]);
    expect(activePaths(list, context)).toEqual(["/admin/settings", list]);
    expect(activePaths(add, context)).toEqual(["/admin/settings", list, add]);
  });

  it("hides the Add submenu when the site is read only", () => {
    const disabled = { ...context, isReadOnly: true };
    const model = navigation(list, disabled);
    expect(model.levels.map(({ label }) => label)).toEqual(["nav.settings"]);
    expect(activePaths(list, disabled)).toEqual(["/admin/settings", list]);
  });

  it("hides the collection and its Add submenu when the feature is off", () => {
    const disabled: AdminSurfaceContext = {
      ...context,
      features: withFeatures(),
    };
    expect(submenuPaths("/admin/settings", disabled)).not.toContain(list);
    expect(navigation(add, disabled).levels).toEqual([]);
    expect(activePaths(add, disabled)).toEqual([]);
  });
});

describe("adminLandingPathOrNull", () => {
  const landing = (level: AdminLevel) =>
    adminLandingPathOrNull(surfaceCtx(level, false, "logistics"));

  it("gives agents no run sheet when Logistics is off", () => {
    expect(adminLandingPathOrNull(surfaceCtx("agent", false))).toBeNull();
  });

  /** The route that serves an address a visitor can type. Request paths drop
   * a trailing slash, so the dashboard serves "/admin" for "/admin/". */
  const routeServingAt = (path: string): AdminDestinationDef => {
    const route = Object.values(ADMIN_SURFACE.destinations).find(
      ({ pattern }) => normalizePath(pattern) === path,
    );
    if (!route) throw new Error(`No admin route serves "${path}"`);
    return route;
  };

  it("lands every role on a route that role can open", () => {
    for (const adminLevel of ALL_ADMIN_LEVELS) {
      const path = landing(adminLevel);
      assert(path !== null);
      assertArrayIncludes(routeServingAt(path).audience, [adminLevel]);
    }
  });

  it("keeps each role's landing page", () => {
    expect(landing("agent")).toBe("/admin/deliveries");
    expect(landing("editor")).toBe("/admin/listings");
    expect(landing("scanner")).toBe("/admin/scanner");
    expect(landing("owner")).toBe("/admin");
    expect(landing("manager")).toBe("/admin");
  });

  it("says which role has no landing", () => {
    // Reached only past the types, which is how a role the declaration does
    // not cover shows itself.
    expect(() => landing("spectator" as AdminLevel)).toThrow(
      'No admin landing is declared for "spectator"',
    );
  });
});
