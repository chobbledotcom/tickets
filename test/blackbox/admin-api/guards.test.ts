/**
 * Every admin JSON API route keeps out a caller who carries no keys, and every
 * id-addressed route answers 404 for an id that no record holds. Every write
 * refuses a body that is not one JSON object, and every route of a feature
 * that is off answers its refusal. The routes come from the admin API resource
 * table, so a new resource is asked as soon as it is declared.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { mapSequential } from "#fp";
import { handleRequest } from "#routes";
import {
  ADMIN_FEATURES_BY_KEY,
  type AdminFeatureKey,
} from "#shared/admin-features.ts";
import { oneServedPath } from "#shared/admin-surface.ts";
import {
  bodyFor,
  type DeclaredRoute,
  declaredRoutes,
  missingPath,
} from "#test/blackbox/admin-api/routes.ts";
import type { App, Target } from "#test/blackbox/driver.ts";
import { loggedInWithFeatures, openApiKey } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockRequest } from "#test-utils/request.ts";

/** The path a route serves with a plausible id, for a guard that runs before
 *  any record lookup. */
const servedPath = (route: DeclaredRoute): string =>
  oneServedPath(route.pattern);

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
  const entries: [string, string][] = [
    ["authorization", `Bearer ${key}`],
    ["host", "localhost"],
  ];
  const headers = new Headers(
    body !== undefined && contentType !== null
      ? [...entries, ["content-type", contentType]]
      : entries,
  );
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

/** The bodies and content types one write route must refuse. A null
 *  content type sends the body without one, as a broken caller does. */
/* jscpd:ignore-start -- static data, not code */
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
  { body: "{}", contentType: "application/jsonp", name: "lookalike type" },
];
/* jscpd:ignore-end */

/** One failure line for each item whose check returned one. A check that
 *  walks several cases may return every line it found. */
const collectFailures = async <Item>(
  items: readonly Item[],
  check: (item: Item) => Promise<string | readonly string[] | null>,
): Promise<string[]> => {
  const checked = await Promise.all(items.map(check));
  return checked.flatMap((failure) =>
    failure === null ? [] : Array.isArray(failure) ? failure : [failure],
  );
};

/** Why one write route failed to refuse each bad body, or nothing when every
 *  case returned the status for its media type and body. */
const badBodyFailures = async (
  app: App,
  key: string,
  route: DeclaredRoute,
): Promise<string[]> => {
  const path = servedPath(route);
  return collectFailures(
    BAD_BODY_CASES,
    async ({ body, contentType, name }) => {
      const answer = await sendRaw(
        app.target,
        key,
        route,
        path,
        body,
        contentType,
      );
      const status = contentType === "application/json" ? 400 : 415;
      return answer.status === status
        ? null
        : `${route.method} ${path} with ${name} answered ${answer.status}`;
    },
  );
};

/** Why the routes of one feature failed to answer its refusal while it was
 *  off, or nothing when every route answered it. The feature is turned back
 *  on before the helper returns. The feature gates test pins the sentence. */
const featureOffFailures = async (
  app: App,
  key: string,
  feature: AdminFeatureKey,
  routes: readonly DeclaredRoute[],
): Promise<string[]> => {
  const path = `/admin/features/${ADMIN_FEATURES_BY_KEY[feature].slug}`;
  await app.submit(path, { enabled: null });
  const failures = await collectFailures(routes, async (route) => {
    const served = servedPath(route);
    const body = route.write ? JSON.stringify(bodyFor(route)) : undefined;
    const answer = await sendRaw(app.target, key, route, served, body);
    return answer.status === 403
      ? null
      : `${route.method} ${served} with ${feature} off answered ${answer.status}`;
  });
  await app.submit(path, { enabled: "true" });
  return failures;
};

describeWithEnv("Admin API guards", { db: true }, () => {
  it("requires authentication before it names methods and keeps them private", async () => {
    const app = await loggedInWithFeatures();
    const path = "/api/admin/item-links";
    const outside = await app.target(mockRequest(path, { method: "POST" }));
    expect(outside.status).toBe(401);
    expect(outside.headers.get("allow")).toBeNull();

    const inside = await app.postRaw(path);
    expect(inside.status).toBe(405);
    expect(inside.headers.get("allow")).toBe("GET");
    expect(inside.headers.get("access-control-allow-origin")).toBeNull();
    expect(inside.headers.get("access-control-expose-headers")).toBeNull();
  });

  it("every route refuses a caller who carries no key", async () => {
    const failures = await collectFailures(declaredRoutes, async (route) => {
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
      return response.status === 401
        ? null
        : `${route.method} ${path} answered ${response.status}`;
    });
    expect(failures).toEqual([]);
  });

  it("every id-addressed route answers 404 for an id no record holds", async () => {
    const app = await loggedInWithFeatures();
    const key = await openApiKey(app);
    const failures = await collectFailures(
      declaredRoutes.filter(({ record }) => record),
      async (route) => {
        const path = missingPath(route);
        const body = route.write ? JSON.stringify(bodyFor(route)) : undefined;
        const answer = await sendRaw(app.target, key, route, path, body);
        const expected = `${route.entry.label} not found`;
        return answer.status === 404 && errorOf(answer.body) === expected
          ? null
          : `${route.method} ${path} answered ${answer.status} ${answer.body}`;
      },
    );
    expect(failures).toEqual([]);
  });

  it("every write refuses a body that is not one JSON object", async () => {
    const app = await loggedInWithFeatures();
    const key = await openApiKey(app);
    const failures = await collectFailures(
      declaredRoutes.filter(({ write }) => write),
      (route) => badBodyFailures(app, key, route),
    );
    expect(failures).toEqual([]);
  });

  it("every route of a feature that is off answers its refusal", async () => {
    const app = await loggedInWithFeatures();
    const key = await openApiKey(app);
    const gated = declaredRoutes.filter(
      (
        route,
      ): route is DeclaredRoute & { entry: { feature: AdminFeatureKey } } =>
        route.entry.feature !== undefined,
    );
    const features = [...new Set(gated.map(({ entry }) => entry.feature))];
    // Feature toggles mutate shared settings; check each feature in turn so
    // off/on writes do not overlap.
    const checked = await mapSequential((feature: AdminFeatureKey) =>
      featureOffFailures(
        app,
        key,
        feature,
        gated.filter(({ entry }) => entry.feature === feature),
      ),
    )(features);
    expect(checked.flat()).toEqual([]);
  });

  it("a refused write stores nothing", async () => {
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
