/**
 * Every admin JSON API route keeps out a caller who carries no keys, and every
 * id-addressed route answers 404 for an id that no record holds. Every write
 * refuses a body that is not one JSON object. The routes come from the admin
 * API resource table, so a new resource is asked as soon as it is declared.
 */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import {
  ADMIN_API_RESOURCES,
  type AdminApiCustomRoute,
  type AdminApiResource,
  adminApiCustomRouteTakesId,
  adminApiIdParam,
  adminApiServes,
} from "#shared/admin-api-resources.ts";
import { oneServedPath } from "#shared/admin-surface.ts";
import type { App, Target } from "#test/blackbox/driver.ts";
import { loggedInWithFeatures, openApiKey } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockRequest } from "#test-utils/mocks.ts";

type JsonMethod = "DELETE" | "GET" | "POST" | "PUT";

/** One route the resource table declares. */
interface DeclaredRoute {
  entry: AdminApiResource;
  method: JsonMethod;
  pattern: string;
  /** The pattern names a record, so a missing id must answer 404. */
  record: boolean;
  /** The method carries a JSON body, so a bad body must answer 400. */
  write: boolean;
}

const MISSING_ID = "999999";

/** The routes of every resource, with the custom routes in place of the
 *  standard route at the same method and path. */
const declaredRoutes = (
  Object.entries(ADMIN_API_RESOURCES) as unknown as [string, AdminApiResource][]
).flatMap(([, entry]) => {
  const base = `/api/admin/${entry.path}`;
  const idParam = adminApiIdParam(entry.label);
  const one = `${base}/:${idParam}`;
  const routes: DeclaredRoute[] = [];
  const add = (
    method: JsonMethod,
    pattern: string,
    record: boolean,
    write: boolean,
  ): void => {
    routes.push({ entry, method, pattern, record, write });
  };
  if (adminApiServes(entry, "list")) add("GET", base, false, false);
  if (adminApiServes(entry, "get")) add("GET", one, true, false);
  if (adminApiServes(entry, "create")) add("POST", base, false, true);
  if (adminApiServes(entry, "update")) add("PUT", one, true, true);
  if (adminApiServes(entry, "delete")) add("DELETE", one, true, true);
  for (const child of Object.values(entry.children ?? {})) {
    const parent = `${base}/:${idParam}/${child.path}`;
    add("POST", parent, true, true);
    add("PUT", `${parent}/:${child.idParam}`, true, true);
    add("DELETE", `${parent}/:${child.idParam}`, true, true);
  }
  for (const custom of Object.values(
    entry.custom ?? {},
  ) as AdminApiCustomRoute[]) {
    add(
      custom.method,
      `${base}/${custom.subpath}`,
      adminApiCustomRouteTakesId(entry, custom),
      custom.method !== "GET",
    );
  }
  const seen = new Set<string>();
  return routes.filter(({ method, pattern }) => {
    const key = `${method} ${pattern}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
});

/** The path a route serves with a plausible id, for a guard that runs before
 *  any record lookup. */
const servedPath = (route: DeclaredRoute): string =>
  oneServedPath(route.pattern);

/** The path a record route serves with an id no record holds. */
const missingPath = (route: DeclaredRoute): string =>
  route.pattern.replaceAll(/:\w+/g, MISSING_ID);

/** The body a write route accepts before it looks its record up. */
const bodyFor = (route: DeclaredRoute): unknown =>
  route.method === "DELETE" ? { confirm_identifier: "missing" } : {};

/** Send one request with an API key, and read the answer as text. A null
 *  content type sends the body without one, as a broken caller does. */
const sendRaw = async (
  target: Target,
  key: string,
  route: DeclaredRoute,
  path: string,
  body: string | undefined,
  contentType: string | null = "application/json",
): Promise<{ body: string; status: number }> => {
  const headers = new Headers({
    authorization: `Bearer ${key}`,
    host: "localhost",
  });
  if (body !== undefined && contentType !== null) {
    headers.set("content-type", contentType);
  }
  const response = await target(
    new Request(`http://localhost${path}`, {
      body: body ?? null,
      headers,
      method: route.method,
    }),
  );
  return { body: await response.text(), status: response.status };
};

/** The error text of an answer that carries JSON. */
const errorOf = (body: string): unknown => {
  const parsed: unknown = JSON.parse(body);
  return typeof parsed === "object" && parsed !== null && "error" in parsed
    ? parsed.error
    : parsed;
};

/** The bodies and content types one write route must refuse with 400. A null
 *  content type sends the body without one, as a broken caller does. */
const BAD_BODY_CASES: readonly {
  body: string;
  contentType: string | null;
  name: string;
}[] = [
  { body: "{", contentType: "application/json", name: "malformed JSON" },
  { body: "[]", contentType: "application/json", name: "an array" },
  { body: "null", contentType: "application/json", name: "null" },
  { body: "1", contentType: "application/json", name: "a number" },
  { body: "{}", contentType: null, name: "no content type" },
  { body: "{}", contentType: "text/plain", name: "text/plain" },
];

/** Why one write route failed to refuse each bad body, or nothing when every
 *  case was refused with 400. */
const badBodyFailures = async (
  app: App,
  key: string,
  route: DeclaredRoute,
): Promise<string[]> => {
  const path = servedPath(route);
  const failures: string[] = [];
  for (const { body, contentType, name } of BAD_BODY_CASES) {
    const answer = await sendRaw(
      app.target,
      key,
      route,
      path,
      body,
      contentType,
    );
    if (answer.status !== 400) {
      failures.push(
        `${route.method} ${path} with ${name} answered ${answer.status}`,
      );
    }
  }
  return failures;
};

describeWithEnv("Admin API guards", { db: true }, () => {
  test("every route refuses a caller who carries no key", async () => {
    const failures: string[] = [];
    for (const route of declaredRoutes) {
      const path = servedPath(route);
      const response = await handleRequest(
        mockRequest(path, {
          ...(route.write
            ? {
                body: "{}",
                headers: { "content-type": "application/json" },
              }
            : {}),
          method: route.method,
        }),
      );
      if (response.status !== 401) {
        failures.push(`${route.method} ${path} answered ${response.status}`);
      }
    }
    expect(failures).toEqual([]);
  });

  test("every id-addressed route answers 404 for an id no record holds", async () => {
    const app = await loggedInWithFeatures();
    const key = await openApiKey(app);
    const failures: string[] = [];
    for (const route of declaredRoutes.filter(({ record }) => record)) {
      const path = missingPath(route);
      const body = route.write ? JSON.stringify(bodyFor(route)) : undefined;
      const answer = await sendRaw(app.target, key, route, path, body);
      const expected = `${route.entry.label} not found`;
      if (answer.status !== 404 || errorOf(answer.body) !== expected) {
        failures.push(
          `${route.method} ${path} answered ${answer.status} ${answer.body}`,
        );
      }
    }
    expect(failures).toEqual([]);
  });

  test("every write refuses a body that is not one JSON object", async () => {
    const app = await loggedInWithFeatures();
    const key = await openApiKey(app);
    const failures: string[] = [];
    for (const route of declaredRoutes.filter(({ write }) => write)) {
      failures.push(...(await badBodyFailures(app, key, route)));
    }
    expect(failures).toEqual([]);
  });

  test("a refused write stores nothing", async () => {
    const app = await loggedInWithFeatures();
    const key = await openApiKey(app);
    const listings = declaredRoutes.find(
      ({ entry, method }) => entry.path === "listings" && method === "POST",
    );
    if (listings === undefined) throw new Error("No listing create route.");
    await sendRaw(app.target, key, listings, "/api/admin/listings", "{");
    const answer = await sendRaw(
      app.target,
      key,
      { ...listings, method: "GET" },
      "/api/admin/listings",
      undefined,
    );
    const listed = JSON.parse(answer.body) as { listings: unknown[] };
    expect(listed.listings).toEqual([]);
  });
});
