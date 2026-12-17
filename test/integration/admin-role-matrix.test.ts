/**
 * Proves the admin surface tells the truth about who can reach each route.
 *
 * Every route the surface declares names the roles that reach it. This walks
 * that declaration and asks each route as every admin role: a role outside the
 * audience must never be served, and a role inside it must never be forbidden.
 * A disagreement here is a real fault — either a link the viewer cannot follow,
 * or a page that serves somebody the surface keeps out.
 *
 * Three kinds of route are asked in the three ways they can answer:
 *
 * - A page taking no parameter answers about the role alone, so both rules are
 *   written about being served (200) and being forbidden (403). Role checks
 *   run before feature checks, so an excluded role always meets 403 while an
 *   admitted role meets 404 when the route's feature is off.
 * - A page for one record needs no record to exist: the gate runs before the
 *   lookup, so a role it excludes meets a 403 whether or not the record is
 *   there. The pages that answer 404 instead are named below, with why.
 * - A route that writes is asked with every method its path serves — a POST
 *   beside a DELETE, and the form page's own GET — each carrying a valid CSRF
 *   token where the method takes a body, so the only thing left to refuse it
 *   is its role gate. A role the declaration excludes is refused before
 *   anything is written or shown.
 */

import { expect } from "@std/expect";
import { beforeEach, describe, it } from "@std/testing/bdd";
import { compact, mapSequential, requiredMapValue } from "#fp";
import { ADMIN_AREA_LOADERS } from "#routes/admin/area-loaders.ts";
import type { AdminDestinationDef } from "#shared/admin-surface/definitions.ts";
import { ADMIN_SURFACE, oneServedPath } from "#shared/admin-surface.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
  getTestSession,
} from "#test-utils/session.ts";
import { type AdminLevel, ALL_ADMIN_LEVELS } from "#types";

const FORBIDDEN = 403;
const NOT_FOUND = 404;
const REDIRECTED = 302;

const declared = Object.values(ADMIN_SURFACE.destinations);

/** Pages, the destinations the router answers with a GET of their own. A
 * write (a settings sub-form, a reorder move, an image upload, a scan) is its
 * own route with its own gate, and the write walks below ask it with its
 * method. Only views are walked as pages. */
const pages = declared.filter((destination) => destination.intent === "view");

/** Pages that answer about the role alone, with no record to look up first. */
const roleOnly = pages.filter(
  (destination) => !destination.pattern.includes(":"),
);

/** Pages for one record, where the gate runs before the record is fetched. */
const recordPages = pages.filter((destination) =>
  destination.pattern.includes(":"),
);

/** The dashboard sends every role it keeps out to that role's own home. */
const REDIRECTED_IDS = new Set(["home"]);

/** What a route answers a role it excludes: forbidden, or a redirect from the
 * dashboard. */
const refusalFor = (destination: AdminDestinationDef): number =>
  REDIRECTED_IDS.has(destination.id) ? REDIRECTED : FORBIDDEN;

/** Every method the admin serves at each path, GET included. A write (a
 * settings sub-form, a reorder move, an image upload, a scan) is its own
 * route with its own gate, and the write walks below ask it with every method
 * its path serves — a path can carry a POST beside a DELETE (the confirmed
 * deletes do), and each method's gate is its own. Only views are walked as
 * pages. */
const servedMethods = async (): Promise<Map<string, string[]>> => {
  const byPath = new Map<string, string[]>();
  for (const loader of Object.values(ADMIN_AREA_LOADERS)) {
    for (const route of Object.keys(await loader.load())) {
      const boundary = route.indexOf(" ");
      const method = route.slice(0, boundary);
      const path = route.slice(boundary + 1);
      byPath.set(path, [...(byPath.get(path) ?? []), method]);
    }
  }
  return byPath;
};

describeWithEnv("admin role matrix", { db: true }, () => {
  const cookies = new Map<AdminLevel, string>();
  let methods: Map<string, string[]>;

  beforeEach(async () => {
    methods = await servedMethods();
    const owner = await getTestSession();
    cookies.set("owner", owner.cookie);
    cookies.set("manager", await createTestManagerSession());
    cookies.set("editor", (await createTestEditorSession()).cookie);
    cookies.set("agent", (await createTestAgentSession()).cookie);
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

  /** The methods a route's own path serves, GET included. A declaration can
   * spell a path's parameters differently from the route (the check-in page
   * does), so only an exact path is askable by method; the manifest proves
   * every declaration is served some other way. */
  const methodsOf = (destination: AdminDestinationDef): readonly string[] =>
    methods.get(destination.pattern) ?? [];

  /** Ask one route as every role it keeps out, reporting each answer that was
   * not the refusal that route owes them. Every method the path serves is
   * asked: a POST beside a DELETE carries two gates, and each must refuse. */
  const refusalsOf = async (
    destination: AdminDestinationDef,
    methodList: readonly string[] = methodsOf(destination),
  ): Promise<string[]> => {
    const path = oneServedPath(destination.pattern);
    const wrong: string[] = [];
    for (const method of methodList) {
      for (const adminLevel of outsidersOf(destination)) {
        const expected = refusalFor(destination);
        const status = await askAs(path, adminLevel, method);
        if (status !== expected) {
          wrong.push(
            `${method} ${destination.pattern} answered ${status} to ${adminLevel}, wanted ${expected}`,
          );
        }
      }
    }
    return wrong;
  };

  /** The declared routes that also take a write at their own path. */
  const writableRoutes = (): AdminDestinationDef[] =>
    declared.filter((one) => methodsOf(one).some((method) => method !== "GET"));

  /** The JSON scanner APIs, whose Content-Type middleware answers 400 before
   * the role gate runs — this suite's form body can neither be admitted nor
   * refused by the role, so the gates are proved by the scanner feature
   * suite instead of here. */
  const JSON_API_WRITE_IDS = new Set(["groupScan", "listingScan"]);

  /** The same routes, less the ones this suite cannot ask: the session-ending
   * logout, and the JSON scanner APIs. Asking `POST /admin/logout` as a role
   * it admits succeeds, and every later request in that walk is then signed
   * out. Logging out is proved by
   * `test/blackbox/contracts/logout.test.ts`. */
  const insiderWritableRoutes = (): AdminDestinationDef[] =>
    writableRoutes().filter(
      (one) => one.id !== "logout" && !JSON_API_WRITE_IDS.has(one.id),
    );

  /** Ask one route as every role it admits, reporting each answer that
   * forbids them. */
  const admissionsOf = async (
    destination: AdminDestinationDef,
    methodList: readonly string[],
  ): Promise<string[]> => {
    const path = oneServedPath(destination.pattern);
    const refused: string[] = [];
    for (const method of methodList) {
      for (const adminLevel of destination.audience) {
        const status = await askAs(path, adminLevel, method);
        if (status === FORBIDDEN) {
          refused.push(
            `${method} ${destination.pattern} refused ${adminLevel}`,
          );
        }
      }
    }
    return refused;
  };

  const askOutsiders = async (
    destinations: readonly AdminDestinationDef[],
    methodList?: readonly string[],
  ): Promise<string[]> => {
    const wrong: string[] = [];
    for (const destination of destinations) {
      wrong.push(...(await refusalsOf(destination, methodList)));
    }
    return wrong;
  };

  it("keeps the backup page but not the software update page", () => {
    const paths = roleOnly.map((one) => one.pattern);
    expect(paths).toContain("/admin/backup");
    expect(paths).not.toContain("/admin/update");
    expect(recordPages.length).toBe(37);
  });

  it("refuses a page to a role it does not declare", async () => {
    expect(await askOutsiders(roleOnly, ["GET"])).toEqual([]);
  });

  it("never forbids a role the page does declare", async () => {
    const refused: string[] = [];
    for (const destination of [...roleOnly, ...recordPages]) {
      for (const adminLevel of destination.audience) {
        const status = await askAs(
          oneServedPath(destination.pattern),
          adminLevel,
        );
        if (status === FORBIDDEN) {
          refused.push(
            `${destination.id} (${destination.pattern}) refused ${adminLevel}`,
          );
        }
      }
    }
    expect(refused).toEqual([]);
  });

  it("refuses a record page before looking the record up", async () => {
    // A record page is asked with GET only: its write methods belong to the
    // write walks below.
    expect(await askOutsiders(recordPages, ["GET"])).toEqual([]);
  });

  it("refuses a write from a role the route does not declare", async () => {
    // The token is real, so a request that gets past the role gate would go
    // on to do the write. Nothing is written while this passes, and a gate
    // that admits too much shows up as an answer that is not a refusal.
    // Every method the path serves is asked, so a DELETE beside a POST
    // cannot carry a gate the surface never saw.
    const wrong = await askOutsiders(
      writableRoutes().filter((one) => !JSON_API_WRITE_IDS.has(one.id)),
    );
    expect(wrong).toEqual([]);
  });

  it("never refuses a write from a role the route does declare", async () => {
    // The mirror of the walk above. Without it a handler could answer 403 to
    // every role, and the refusal walk would still pass while the route was
    // reachable by nobody. What the write then does is each feature's own
    // suite to prove; here the question is only whether the gate let it in.
    const refused: string[] = [];
    for (const destination of insiderWritableRoutes()) {
      refused.push(
        ...(await admissionsOf(destination, [...methodsOf(destination)])),
      );
    }
    expect(refused).toEqual([]);
  });

  it("covers every served write method and its form page", () => {
    const served = [...methods].filter(([, verbs]) =>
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

  it("answers 404 on every served method of every feature-gated route when all features are off", async () => {
    using _env = withEnv({
      ADMIN_EMAIL_ADDRESS: undefined,
      BUNNY_API_KEY: undefined,
      BUNNY_DNS_SUBDOMAIN_SUFFIX: undefined,
      BUNNY_DNS_ZONE_ID: undefined,
      BUNNY_SCRIPT_ID: undefined,
      CAN_BUILD_SITES: undefined,
    });
    const gated = declared.filter(
      (destination) => destination.features !== undefined,
    );
    expect(gated.length).toBeGreaterThan(0);
    const checks = gated.flatMap((destination) => {
      const path = oneServedPath(destination.pattern);
      const multipart = destination.pattern.endsWith("/images/upload");
      const admitted = destination.audience[0]!;
      return methodsOf(destination).map((method) => ({
        admitted,
        destination,
        method,
        multipart,
        path,
      }));
    });
    const leaked = compact(
      await mapSequential(
        async ({
          admitted,
          destination,
          method,
          multipart,
          path,
        }: (typeof checks)[number]) => {
          const status = await askAs(path, admitted, method, multipart);
          return status === NOT_FOUND
            ? null
            : `${method} ${destination.pattern} (${destination.features?.join("+")}) answered ${status}, wanted ${NOT_FOUND}`;
        },
      )(checks),
    );
    expect(leaked).toEqual([]);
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
