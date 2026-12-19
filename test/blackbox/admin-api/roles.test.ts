/**
 * Every admin JSON API route enforces its declared role audience over browser
 * cookie+CSRF sessions: every role outside the audience gets 403 Forbidden
 * (with a real signed CSRF token, so the role gate — not CSRF — refuses it),
 * and every role inside the audience is never answered 403.
 *
 * The route list comes from `ADMIN_API_RESOURCES`, and every resource entry
 * below is type-checked against `AdminApiResourceName`, so a new API resource
 * must name its audience as soon as it is declared.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { mapSequential } from "#fp";
import type { AdminApiResourceName } from "#shared/admin-api-resources.ts";
import {
  type AdminDestinationId,
  adminDestination,
  oneServedPath,
} from "#shared/admin-surface.ts";
import {
  bodyFor,
  type DeclaredRoute,
  declaredRoutes,
  missingPath,
} from "#test/blackbox/admin-api/routes.ts";
import { type Api, createSessionApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { loggedInWithFeatures } from "#test/blackbox/seed.ts";
import { formToken } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { type AdminLevel, ALL_ADMIN_LEVELS } from "#types";

type ResourceAudience = {
  readonly base: AdminDestinationId;
  readonly delete?: AdminDestinationId;
  readonly overrides?: Readonly<Record<string, AdminDestinationId>>;
};

/** The admin surface destination that governs each API resource's audience.
 *  Mirrors the `recordJsonPolicy(...)` calls in the API route modules so any
 *  drift between declaration and handler fails loudly. */
const RESOURCE_AUDIENCES: Record<AdminApiResourceName, ResourceAudience> = {
  "attendee-statuses": {
    base: "statuses",
    delete: "statusDelete",
  },
  attendees: { base: "attendees" },
  attributes: { base: "attributes", delete: "attributeDelete" },
  categories: { base: "categories", delete: "categoryDelete" },
  "external-sources": { base: "externalSources" },
  groups: { base: "groups", delete: "groupDelete" },
  holidays: { base: "holidays", delete: "holidayDelete" },
  images: { base: "images", delete: "imageDelete" },
  "item-links": { base: "images" },
  listings: {
    base: "listings",
    delete: "listingDelete",
    overrides: {
      "GET /api/admin/listings/:listingId/attendees": "listingDelete",
      "POST /api/admin/listings/:listingId/deactivate": "listingDelete",
      "POST /api/admin/listings/:listingId/reactivate": "listingDelete",
    },
  },
  questions: { base: "questions", delete: "questionDelete" },
  redirects: { base: "redirects", delete: "redirectDelete" },
  reviews: { base: "siteReviews", delete: "reviewDelete" },
  "service-costs": { base: "servicingCost" },
  "service-events": { base: "servicing" },
  settings: { base: "settingsAppearance" },
  "site-pages": {
    base: "sitePages",
    delete: "sitePageDelete",
    overrides: {
      "DELETE /api/admin/site-pages/terms": "settingsTerms",
      "GET /api/admin/site-pages/terms": "settingsTerms",
      "POST /api/admin/site-pages/terms": "settingsTerms",
      "PUT /api/admin/site-pages/terms": "settingsTerms",
    },
  },
  "stock-holds": { base: "stockItems" },
  "stock-items": {
    base: "stockItems",
    delete: "stockItemDelete",
    overrides: {
      "DELETE /api/admin/stock-items/:itemId/notes": "stockItemNoteDelete",
      "GET /api/admin/stock-items/:itemId/images": "stockItemImages",
      "GET /api/admin/stock-items/:itemId/notes": "stockItemNote",
      "POST /api/admin/stock-items/:itemId/images": "stockItemImagesUpload",
      "POST /api/admin/stock-items/:itemId/move": "stockScanner",
      "POST /api/admin/stock-items/:itemId/notes": "stockItemNote",
      "POST /api/admin/stock-items/:itemId/transition": "stockScanner",
      "PUT /api/admin/stock-items/:itemId/images": "stockItemImages",
    },
  },
  "stock-locations": {
    base: "stockLocations",
    delete: "stockLocationDelete",
    overrides: {
      "DELETE /api/admin/stock-locations/:locationId/notes":
        "stockLocationNoteDelete",
      "GET /api/admin/stock-locations/:locationId/images":
        "stockLocationImages",
      "GET /api/admin/stock-locations/:locationId/notes": "stockLocationNote",
      "POST /api/admin/stock-locations/:locationId/images":
        "stockLocationImagesUpload",
      "POST /api/admin/stock-locations/:locationId/notes": "stockLocationNote",
      "PUT /api/admin/stock-locations/:locationId/images":
        "stockLocationImages",
    },
  },
  "stock-pools": { base: "stockPools", delete: "stockPoolDelete" },
  warehouse: {
    base: "stockItems",
    overrides: {
      "GET /api/admin/warehouse/inspect": "stockScanner",
      "GET /api/admin/warehouse/labels": "stockLabels",
      "GET /api/admin/warehouse/scan": "stockScanner",
      "PUT /api/admin/warehouse/settings": "settingsWarehouse",
    },
  },
};

/** Whether `route` is a top-level record DELETE (not a nested child DELETE). */
const isTopLevelDelete = (route: DeclaredRoute): boolean =>
  route.method === "DELETE" &&
  route.pattern ===
    `/api/admin/${route.entry.path}/:${route.pattern.split("/:")[1]}`;

/** The roles that may reach `route`. */
const audienceOf = (route: DeclaredRoute): readonly AdminLevel[] => {
  const spec = RESOURCE_AUDIENCES[route.entry.path as AdminApiResourceName];
  const key = `${route.method} ${route.pattern}`;
  const destination =
    spec.overrides?.[key] ??
    (isTopLevelDelete(route) && spec.delete ? spec.delete : spec.base);
  return adminDestination(destination).audience;
};

/** Send one probe against `route` using `client`, targeting a missing record
 *  id when parameterized so insider writes never persist side effects. */
const probe = (client: Api, route: DeclaredRoute) => {
  const path = route.record ? missingPath(route) : oneServedPath(route.pattern);
  const body = route.write ? bodyFor(route) : undefined;
  switch (route.method) {
    case "GET":
      return client.get(path);
    case "POST":
      return client.post(path, body);
    case "PUT":
      return client.put(path, body);
    case "DELETE":
      return client.del(path, body);
  }
};

/** One cookie+CSRF API client per admin role, all carrying a real signed CSRF
 *  token so every 403 proves the role gate rather than a token failure. */
const roleClients = async (): Promise<Map<AdminLevel, Api>> => {
  const owner = await loggedInWithFeatures();
  const csrf = await formToken(owner);
  const cookies: [AdminLevel, string][] = [
    ["owner", owner.cookieHeader()],
    ["manager", await createTestManagerSession()],
    ["editor", (await createTestEditorSession()).cookie],
    ["agent", (await createTestAgentSession()).cookie],
    ["scanner", (await createTestScannerSession()).cookie],
  ];
  return new Map(
    cookies.map(([role, cookie]) => [
      role,
      createSessionApi(inProcess, cookie, csrf),
    ]),
  );
};

/** Check one `(route, role)` pair and return a failure line, or null on pass. */
const checkRoleRoute = async (
  clients: Map<AdminLevel, Api>,
  route: DeclaredRoute,
  allowed: ReadonlySet<AdminLevel>,
  role: AdminLevel,
): Promise<string | null> => {
  const client = clients.get(role);
  if (!client) throw new Error(`Missing client for ${role}`);
  const answer = await probe(client, route);
  if (!allowed.has(role)) {
    const forbidden =
      answer.status === 403 &&
      JSON.stringify(answer.body) === '{"error":"Forbidden"}';
    return forbidden
      ? null
      : `outsider ${role} -> ${route.method} ${route.pattern}: ${answer.status} ${JSON.stringify(answer.body)}`;
  }
  return answer.status === 403
    ? `insider ${role} -> ${route.method} ${route.pattern}: 403 ${JSON.stringify(answer.body)}`
    : null;
};

describeWithEnv("Admin API role matrix", { db: true, storage: "local" }, () => {
  it("refuses every role outside a route's audience with 403 Forbidden and never forbids an allowed role", async () => {
    const clients = await roleClients();
    const checked = await mapSequential(async (route: DeclaredRoute) => {
      const allowed = new Set(audienceOf(route));
      return await Promise.all(
        ALL_ADMIN_LEVELS.map((role) =>
          checkRoleRoute(clients, route, allowed, role),
        ),
      );
    })(declaredRoutes);
    const failures = checked
      .flat()
      .filter((line): line is string => line !== null);
    expect(failures).toEqual([]);
  });
});
