/**
 * Compare each route with its declared audience. A record lookup can return
 * 404 even after admission. For tabs, ask again with real records and require
 * a successful GET for every admitted role.
 */

import { expect } from "@std/expect";
import { beforeEach, describe, it } from "@std/testing/bdd";
import { requiredMapValue } from "#fp";
import { ADMIN_AREA_LOADERS } from "#routes/admin/area-loaders.ts";
import type { AdminDestinationDef } from "#shared/admin-surface/definitions.ts";
import {
  ADMIN_SURFACE,
  type AdminDestinationId,
  adminDestination,
  adminDestinationAt,
  adminRecordPath,
  oneServedPath,
} from "#shared/admin-surface.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { requireValue } from "#shared/required-value.ts";
import { openShop } from "#test/blackbox/seed.ts";
import { seedAllSubjects } from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestBuiltSite } from "#test-utils/db-helpers/built-sites.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createTestNewsPost,
  createTestSitePage,
} from "#test-utils/db-helpers/misc.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
  getTestSession,
} from "#test-utils/session.ts";
import { type AdminLevel, ALL_ADMIN_LEVELS } from "#types";
import { routeParts, routeServes } from "./admin-route-matching.ts";

const FORBIDDEN = 403;
const NOT_FOUND = 404;
const REDIRECTED = 302;

const declared = Object.values(ADMIN_SURFACE.destinations);

const pages = declared.filter((destination) => destination.intent === "view");

/** Pages that answer about the role alone, with no record to look up first. */
const roleOnly = pages.filter(
  (destination) => !destination.pattern.includes(":"),
);

/** Pages for one record, where the gate runs before the record is fetched. */
const recordPages = pages.filter((destination) =>
  destination.pattern.includes(":"),
);

/** With Logistics off, the agent sees an explanation instead of a redirect. */
const refusalFor = (destination: AdminDestinationDef, role: AdminLevel) => {
  if (destination.id !== "home") return FORBIDDEN;
  return role === "agent" ? 200 : REDIRECTED;
};

/** A wildcard also matches POST-only names such as /note. Name real tabs
 * here and prove that each one opens before we trust its disabled result. */
const tabsFor = (record: number, ...ids: AdminDestinationId[]) =>
  ids.map((id) => ({
    destination: adminDestination(id),
    path: adminRecordPath(id, record),
  }));

const switchableTabs = (
  listing: number,
  agent: number,
  site: number,
  news: number,
  page: number,
) => [
  ...tabsFor(listing, "listingAttributes", "listingQuestions", "listingStock"),
  ...tabsFor(agent, "userAgents"),
  ...tabsFor(site, "builtSiteEdit", "builtSiteSupportMessage"),
  ...tabsFor(news, "newsEdit", "newsActions", "newsImages"),
  ...tabsFor(
    page,
    "sitePageEdit",
    "sitePageActions",
    "sitePageImages",
    "sitePageItems",
  ),
];

/** Records that prevent their feature from being switched off. There can
 * be no such record for the disabled route, only for its positive control. */
const lockedTabs = (
  category: number,
  modifier: number,
  item: number,
  location: number,
) => [
  ...tabsFor(category, "categoryEdit"),
  ...tabsFor(modifier, "modifierEdit"),
  ...tabsFor(item, "stockItemEdit", "stockItemImages", "stockItemAttributes"),
  ...tabsFor(
    location,
    "stockLocationEdit",
    "stockLocationImages",
    "stockLocationAttributes",
  ),
];

const tabStatus = (
  tab: AdminDestinationDef,
  parent: AdminDestinationDef,
  level: AdminLevel,
) => {
  if (!parent.audience.includes(level)) return FORBIDDEN;
  return tab.audience.includes(level) ? 200 : NOT_FOUND;
};

const servedMethods = async (): Promise<Map<string, string[]>> => {
  const byPath = new Map<string, string[]>();
  for (const loader of Object.values(ADMIN_AREA_LOADERS)) {
    for (const route of Object.keys(await loader.load())) {
      const [method, path] = routeParts(route);
      byPath.set(path, [...(byPath.get(path) ?? []), method]);
    }
  }
  return byPath;
};

describeWithEnv("admin role matrix", { db: true }, () => {
  const cookies = new Map<AdminLevel, string>();
  let fixture: { agentId: number; methods: Map<string, string[]> };

  beforeEach(async () => {
    const methods = await servedMethods();
    const owner = await getTestSession();
    cookies.set("owner", owner.cookie);
    cookies.set("manager", await createTestManagerSession());
    cookies.set("editor", (await createTestEditorSession()).cookie);
    const agent = await createTestAgentSession();
    fixture = { agentId: agent.userId, methods };
    cookies.set("agent", agent.cookie);
    cookies.set("scanner", (await createTestScannerSession()).cookie);
  });

  /** Ask one path as one role. A write carries a real CSRF token, so the role
   * gate is the only thing left that can refuse it. */
  const askAs = async (
    path: string,
    adminLevel: AdminLevel,
    method = "GET",
    multipart = false,
  ): Promise<number> => {
    const { handleRequest } = await import("#routes");
    const headers: Record<string, string> = {
      cookie: requiredMapValue(cookies, adminLevel),
      host: "localhost",
    };
    if (method === "GET") {
      const read = new Request(`http://localhost${path}`, { headers });
      return (await handleRequest(read)).status;
    }
    const csrfToken = await signCsrfToken();
    const body = multipart
      ? (() => {
          const form = new FormData();
          form.append("csrfToken", csrfToken);
          return form;
        })()
      : new URLSearchParams({ csrfToken }).toString();
    if (!multipart) {
      headers["content-type"] = "application/x-www-form-urlencoded";
    }
    const write = new Request(`http://localhost${path}`, {
      body,
      headers,
      method,
    });
    return (await handleRequest(write)).status;
  };

  /** The roles a route keeps out. */
  const outsidersOf = (destination: AdminDestinationDef): AdminLevel[] =>
    ALL_ADMIN_LEVELS.filter((level) => !destination.audience.includes(level));

  /** Never infer a write from a matching GET wildcard. */
  const methodsOf = (destination: AdminDestinationDef): readonly string[] =>
    fixture.methods.get(destination.pattern) ?? [];

  const methodsWithTab = (route: AdminDestinationDef, tab?: string) => {
    const exact = methodsOf(route);
    return tab && !exact.includes("GET") ? [...exact, "GET"] : exact;
  };

  /** The declared routes that also take a write at their own path. */
  const writableRoutes = (): AdminDestinationDef[] =>
    declared.filter((one) => methodsOf(one).some((method) => method !== "GET"));

  // The scanners require JSON before the role check.
  const JSON_API_WRITE_IDS = new Set(["groupScan", "listingScan"]);

  // A successful logout would sign the role out for all subsequent requests.
  const insiderWritableRoutes = (): AdminDestinationDef[] =>
    writableRoutes().filter(
      (one) => one.id !== "logout" && !JSON_API_WRITE_IDS.has(one.id),
    );

  const expectOutsidersRefused = async (
    destinations: readonly AdminDestinationDef[],
    methodList?: readonly string[],
  ): Promise<void> => {
    for (const destination of destinations) {
      const path = oneServedPath(destination.pattern);
      for (const method of methodList ?? methodsOf(destination)) {
        for (const role of outsidersOf(destination)) {
          const status = await askAs(path, role, method);
          expect(status, `${role}: ${method} ${path}`).toBe(
            refusalFor(destination, role),
          );
        }
      }
    }
  };

  it("keeps the backup page but not the software update page", () => {
    const paths = roleOnly.map((one) => one.pattern);
    expect(paths).toContain("/admin/backup");
    expect(paths).not.toContain("/admin/update");
  });

  it("refuses a page to a role it does not declare", async () => {
    await expectOutsidersRefused(roleOnly, ["GET"]);
  });

  it("never forbids a role the page does declare", async () => {
    for (const { audience, pattern } of pages) {
      const path = oneServedPath(pattern);
      for (const role of audience) {
        expect(await askAs(path, role), `${role}: ${path}`).not.toBe(FORBIDDEN);
      }
    }
  });

  it("refuses a record page before looking the record up", async () => {
    await expectOutsidersRefused(recordPages, ["GET"]);
  });

  it("refuses a write from a role the route does not declare", async () => {
    await expectOutsidersRefused(
      writableRoutes().filter((one) => !JSON_API_WRITE_IDS.has(one.id)),
    );
  });

  it("never refuses a write from a role the route does declare", async () => {
    for (const destination of insiderWritableRoutes()) {
      const path = oneServedPath(destination.pattern);
      for (const method of methodsOf(destination)) {
        for (const role of destination.audience) {
          const status = await askAs(path, role, method);
          expect(status, `${role}: ${method} ${path}`).not.toBe(FORBIDDEN);
        }
      }
    }
  });

  it("covers every served write method and its form page", () => {
    const served = [...fixture.methods].filter(([, verbs]) =>
      verbs.some((verb) => verb !== "GET"),
    );
    const asked = writableRoutes().map(
      (one) => [one.pattern, methodsOf(one)] as const,
    );
    expect(new Map(asked)).toEqual(new Map(served));
    const inside = new Set(insiderWritableRoutes().map((one) => one.pattern));
    const excluded = writableRoutes()
      .filter((one) => !inside.has(one.pattern))
      .map((one) => one.id);
    expect(excluded.toSorted()).toEqual(["groupScan", "listingScan", "logout"]);
  });

  it("serves each declared tab only to its audience on a real record", async () => {
    using _env = withEnv({
      BUNNY_API_KEY: undefined,
      CAN_BUILD_SITES: "true",
      STORAGE_ZONE_KEY: "test-key",
      STORAGE_ZONE_NAME: "test-zone",
    });
    const records = await seedAllSubjects(await openShop());
    const site = await createTestBuiltSite();
    const tabs = [
      ...switchableTabs(
        records.listing.id,
        fixture.agentId,
        site.id,
        records.newsId,
        records.pageId,
      ),
      ...lockedTabs(
        records.categoryId,
        records.modifierId,
        records.stockItemId,
        records.stockLocationId,
      ),
      ...tabsFor(
        records.attendeeId,
        "attendeeActions",
        "attendeeEdit",
        "attendeeLogistics",
      ),
      ...tabsFor(
        records.listing.id,
        "listingEdit",
        "listingImages",
        "listingQr",
      ),
      ...tabsFor(records.groupId, "groupEdit", "groupImages"),
      ...tabsFor(records.statusId, "statusEdit"),
      ...tabsFor(records.holidayId, "holidayEdit"),
    ];
    const wildcard = "/:tab";
    const routes = [...fixture.methods].filter(
      ([pattern, verbs]) => pattern.endsWith(wildcard) && verbs.includes("GET"),
    );
    for (const { destination, path } of tabs) {
      const [route] = requireValue(
        routes.find(([pattern]) => routeServes(pattern, path)),
        `No GET route for ${path}`,
      );
      const parent = adminDestinationAt(route.slice(0, -wildcard.length));
      for (const level of ALL_ADMIN_LEVELS) {
        const expected = tabStatus(destination, parent, level);
        expect(await askAs(path, level), `${level}: ${path}`).toBe(expected);
      }
    }
  });

  it("answers 404 on every served method of every feature-gated route when all features are off", async () => {
    using _env = withEnv({
      ADMIN_EMAIL_ADDRESS: undefined,
      BUNNY_API_KEY: undefined,
      BUNNY_DNS_SUBDOMAIN_SUFFIX: undefined,
      BUNNY_DNS_ZONE_ID: undefined,
      BUNNY_SCRIPT_ID: undefined,
      CAN_BUILD_SITES: undefined,
    });
    const listing = await createTestListing({ name: "Show" });
    const site = await createTestBuiltSite();
    const news = await createTestNewsPost("News");
    const page = await createTestSitePage("welcome");
    const tabs = [
      ...switchableTabs(listing.id, fixture.agentId, site.id, news.id, page.id),
      ...lockedTabs(1, 1, 1, 1),
    ];
    const recordPaths = new Map(
      tabs.map(({ destination, path }) => [destination.id, path]),
    );
    for (const destination of declared) {
      const tab = recordPaths.get(destination.id);
      if (!destination.features && !tab) continue;
      const path = tab ?? oneServedPath(destination.pattern);
      const multipart = path.endsWith("/images/upload");
      const role = requireValue(destination.audience[0], destination.id);
      const verbs = methodsWithTab(destination, tab);
      expect(verbs, `No route or tab fixture for ${path}`).not.toEqual([]);
      for (const method of verbs) {
        const status = await askAs(path, role, method, multipart);
        expect(status, `${role}: ${method} ${path}`).toBe(NOT_FOUND);
      }
    }
  });
});

describe("the routes this suite cannot ask", () => {
  it("are the writes at a path no route declares", async () => {
    // A write with no declared path takes its roles from its handler alone,
    // and nothing above compares the two. Every write now declares a path, so
    // the gap cannot widen unnoticed.
    const paths = new Set(declared.map((one) => one.pattern));
    const served = await servedMethods();
    const undeclared = [...served.entries()]
      .filter(
        ([path, servedMethods]) =>
          servedMethods.some((method) => method !== "GET") && !paths.has(path),
      )
      .map(([path]) => path);
    expect(undeclared).toEqual([]);
  });
});
