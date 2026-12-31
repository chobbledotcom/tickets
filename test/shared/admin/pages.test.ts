import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { NavNode } from "#features/site-pages/types.ts";
import {
  parseEnabledFeatures,
  setFeatureEnabled,
} from "#shared/admin/features.ts";
import {
  adminLandingPath,
  adminNavigation,
  entityReturnPath,
  readOnlyGetRoutePatterns,
  readOnlyWriteRoutePatterns,
} from "#shared/admin/pages.ts";
import type {
  AdminDestinationDef,
  AdminSurfaceContext,
} from "#shared/admin-surface/definitions.ts";
import type { NavActive } from "#shared/admin-surface/faces.ts";
import { ADMIN_SURFACE } from "#shared/admin-surface/index.ts";
import { normalizePath } from "#shared/path.ts";
import { type AdminLevel, ALL_ADMIN_LEVELS } from "#types";

const DEFAULT_ENABLED_FEATURES = parseEnabledFeatures("");

const baseContext = {
  adminLevel: "owner" as const,
  builder: false,
  domains: false,
  enabledFeatures: DEFAULT_ENABLED_FEATURES,
  mode: "normal" as const,
  storage: false,
  support: false,
};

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
    const context = {
      ...baseContext,
      adminLevel: "editor" as const,
    };
    expect(rootPaths(context)).not.toContain("/admin/site");
    const enabledFeatures = setFeatureEnabled(
      DEFAULT_ENABLED_FEATURES,
      "site",
      true,
    );
    expect(rootPaths({ ...context, enabledFeatures })).toContain("/admin/site");
  });

  it("applies per-link feature visibility", () => {
    expect(rootPaths(baseContext)).not.toContain("/admin/built-sites");
    const context = { ...baseContext, builder: true, support: true };
    expect(rootPaths(context)).toContain("/admin/built-sites");
    expect(submenuPaths("/admin/settings", context)).not.toContain(
      "/admin/built-sites",
    );
    expect(submenuPaths("/admin/guide", context)).toContain("/admin/support");
    const attributesEnabled = setFeatureEnabled(
      DEFAULT_ENABLED_FEATURES,
      "attributes",
      true,
    );
    const enabledFeatures = setFeatureEnabled(
      attributesEnabled,
      "questions",
      true,
    );
    assertArrayIncludes(
      submenuPaths("/admin/settings", { ...context, enabledFeatures }),
      ["/admin/attributes", "/admin/questions"],
    );
  });

  it("shows the Invoices section only when Invoices is enabled", () => {
    expect(rootPaths(baseContext)).not.toContain("/admin/invoices");
    const enabledFeatures = setFeatureEnabled(
      DEFAULT_ENABLED_FEATURES,
      "invoices",
      true,
    );
    expect(rootPaths({ ...baseContext, enabledFeatures })).toContain(
      "/admin/invoices",
    );
  });

  it("derives read-only blocks from destination intent", () => {
    assertArrayIncludes(readOnlyGetRoutePatterns(), ["/admin/listing/new"]);
    assert(!readOnlyGetRoutePatterns().includes("/admin/listings"));
  });

  it("keeps only the declared writes open, by mode", () => {
    // Update mode keeps sign-in and sign-out, and nothing else.
    expect(readOnlyWriteRoutePatterns("updating")).toEqual([
      "/admin/login",
      "/admin/logout",
    ]);
    // Ordinary read-only mode also keeps the operations a working site
    // cannot pause.
    assertArrayIncludes(readOnlyWriteRoutePatterns("read-only"), [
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
  const ownerContext = {
    ...baseContext,
    enabledFeatures: setFeatureEnabled(DEFAULT_ENABLED_FEATURES, "money", true),
  };

  it("shows Money without an empty submenu", () => {
    const model = navigation("/admin/ledger", ownerContext);
    expect(activePaths("/admin/ledger", ownerContext)).toEqual([
      "/admin/ledger",
    ]);
    expect(model.levels).toEqual([]);
  });

  it("hides an add link while the site is read only, keeping the list link", () => {
    const disabled = { ...ownerContext, mode: "read-only" as const };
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
  const context = {
    ...baseContext,
    enabledFeatures: setFeatureEnabled(
      DEFAULT_ENABLED_FEATURES,
      "questions",
      true,
    ),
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
    const disabled = { ...context, mode: "read-only" as const };
    const model = navigation(list, disabled);
    expect(model.levels.map(({ label }) => label)).toEqual(["nav.settings"]);
    expect(activePaths(list, disabled)).toEqual(["/admin/settings", list]);
  });

  it("hides the collection and its Add submenu when the feature is off", () => {
    const disabled = {
      ...context,
      enabledFeatures: setFeatureEnabled(
        context.enabledFeatures,
        "questions",
        false,
      ),
    };
    expect(submenuPaths("/admin/settings", disabled)).not.toContain(list);
    expect(navigation(add, disabled).levels).toEqual([]);
    expect(activePaths(add, disabled)).toEqual([]);
  });
});

describe("adminLandingPath", () => {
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
      assertArrayIncludes(
        routeServingAt(adminLandingPath(adminLevel)).audience,
        [adminLevel],
      );
    }
  });

  it("keeps each role's landing page", () => {
    expect(adminLandingPath("agent")).toBe("/admin/deliveries");
    expect(adminLandingPath("editor")).toBe("/admin/listings");
    expect(adminLandingPath("scanner")).toBe("/admin/scanner");
    expect(adminLandingPath("owner")).toBe("/admin");
    expect(adminLandingPath("manager")).toBe("/admin");
  });

  it("says which role has no landing", () => {
    // Reached only past the types, which is how a role the declaration does
    // not cover shows itself.
    expect(() => adminLandingPath("spectator" as AdminLevel)).toThrow(
      'No admin landing is declared for "spectator"',
    );
  });
});
