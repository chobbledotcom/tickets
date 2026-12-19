/**
 * Every admin write that read-only mode blocks answers the redirect to the
 * read-only page, and every admin API write answers the API refusal. Update
 * mode blocks the narrower set its routes declare. The routes come from the
 * admin surface, so a new write is asked as soon as it is declared.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  readOnlyGetRoutePatterns,
  readOnlyWriteRoutePatterns,
} from "#shared/admin-pages.ts";
import { ADMIN_SURFACE, oneServedPath } from "#shared/admin-surface.ts";
import {
  type DeclaredRoute,
  declaredRoutes,
} from "#test/blackbox/admin-api/routes.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** Every admin write the surface declares. */
const WRITES = Object.values(ADMIN_SURFACE.destinations).filter(
  (route) => route.intent === "write-form",
);

/** One mode's blocked writes and its API refusal. */
type Mode = {
  apiStatus: number;
  blockedGets: readonly string[];
  env: Record<string, string | undefined>;
  name: string;
  /** The writes this mode keeps open. */
  safe: ReadonlySet<string>;
  /** The scanner routes check the update state themselves, and answer their
   *  own refusal. Their two tests stay. */
  scansClose: boolean;
};

const MODES: readonly Mode[] = [
  {
    apiStatus: 403,
    blockedGets: readOnlyGetRoutePatterns(false),
    env: { READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" },
    name: "read-only",
    safe: new Set(readOnlyWriteRoutePatterns(false)),
    scansClose: false,
  },
  {
    apiStatus: 503,
    blockedGets: readOnlyGetRoutePatterns(true),
    env: { READ_ONLY_FROM: undefined, UPDATE_IN_PROGRESS: "1" },
    name: "update-mode",
    safe: new Set(readOnlyWriteRoutePatterns(true)),
    scansClose: true,
  },
];

/** One form request, as a browser sends it. */
const formRequest = (path: string, method: "DELETE" | "POST"): Request =>
  new Request(`http://localhost${path}`, {
    body: method === "POST" ? "name=test" : null,
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      host: "localhost",
    },
    method,
  });

/** One JSON request, as the admin API client sends it. */
const jsonRequest = (route: DeclaredRoute, path: string): Request =>
  new Request(`http://localhost${path}`, {
    body: "{}",
    headers: { "content-type": "application/json", host: "localhost" },
    method: route.method,
  });

const pageBlocked = (page: {
  location: string | null;
  status: number;
}): boolean => page.status === 302 && page.location === "/read-only";

/** Why the listed pages were not redirected to the read-only page. */
const getFailures = async (
  app: App,
  blockedGets: readonly string[],
): Promise<string[]> => {
  const failures = await Promise.all(
    blockedGets.map(async (pattern) => {
      const path = oneServedPath(pattern);
      const page = await app.get(path);
      return pageBlocked(page)
        ? null
        : `GET ${path} answered ${page.status} ${page.location}`;
    }),
  );
  return failures.filter((failure): failure is string => failure !== null);
};

/** The writes one mode blocks. */
const blockedWrites = (mode: Mode) =>
  WRITES.filter(
    ({ pattern }) =>
      !mode.safe.has(pattern) &&
      !(mode.scansClose && pattern.endsWith("/scan")),
  );

/** Why the listed writes were not redirected to the read-only page. */
const writeFailures = async (
  app: App,
  writes: readonly (typeof WRITES)[number][],
): Promise<string[]> => {
  const checked = await Promise.all(
    writes.map(async ({ pattern }) => {
      const path = oneServedPath(pattern);
      const answers = await Promise.all(
        (["POST", "DELETE"] as const).map(async (method) => {
          const answer = await app.target(formRequest(path, method));
          const page = {
            location: answer.headers.get("location"),
            status: answer.status,
          };
          return pageBlocked(page)
            ? null
            : `${method} ${path} answered ${page.status} ${page.location}`;
        }),
      );
      return answers.filter((failure): failure is string => failure !== null);
    }),
  );
  return checked.flat();
};

/** Why the listed admin API writes were not refused with `status`. */
const apiFailures = async (app: App, status: number): Promise<string[]> => {
  const failures = await Promise.all(
    declaredRoutes
      .filter(({ write }) => write)
      .map(async (route) => {
        const path = oneServedPath(route.pattern);
        const answer = await app.target(jsonRequest(route, path));
        return answer.status === status
          ? null
          : `${route.method} ${path} answered ${answer.status}`;
      }),
  );
  return failures.filter((failure): failure is string => failure !== null);
};

for (const mode of MODES) {
  describeWithEnv(`${mode.name} writes`, { db: true, env: mode.env }, () => {
    it("every write page redirects to the read-only page", async () => {
      expect(await getFailures(createApp(inProcess), mode.blockedGets)).toEqual(
        [],
      );
    });

    it("every blocked admin write redirects to the read-only page", async () => {
      expect(
        await writeFailures(createApp(inProcess), blockedWrites(mode)),
      ).toEqual([]);
    });

    it("every admin API write answers the refusal of its mode", async () => {
      expect(await apiFailures(createApp(inProcess), mode.apiStatus)).toEqual(
        [],
      );
    });

    it("the writes the routes keep open are not redirected", async () => {
      const app = createApp(inProcess);
      for (const { pattern } of WRITES.filter(({ pattern }) =>
        mode.safe.has(pattern),
      )) {
        const path = oneServedPath(pattern);
        const answer = await app.target(formRequest(path, "POST"));
        expect(answer.headers.get("location")).not.toBe("/read-only");
      }
    });
  });
}
