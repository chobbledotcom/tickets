/**
 * Every admin address keeps out a visitor who is not logged in, and every
 * admin write refuses a form that carries a wrong token. The addresses come
 * from the admin surface, so a new route is asked as soon as it is declared.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { ADMIN_SURFACE, oneServedPath } from "#shared/admin-surface.ts";
import { createApp, inProcess, type Page } from "#test/blackbox/driver.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** The pages that a visitor who is not logged in can open: the login form,
 * which the dashboard address also shows. */
const PUBLIC_IDS = new Set(["home", "login"]);

/** The scanner's JSON reads answer a script, so they refuse with 401, not a
 * redirect to the login page. */
const JSON_READ_IDS = new Set([
  "groupScanCache",
  "groupScanSearch",
  "listingScanCache",
  "listingScanSearch",
]);

/** The scanner's JSON routes refuse a form body with 400 before they look at
 * the session. */
const JSON_WRITE_IDS = new Set([...JSON_READ_IDS, "groupScan", "listingScan"]);

const declared = Object.values(ADMIN_SURFACE.destinations).filter(
  (destination) => !PUBLIC_IDS.has(destination.id),
);

const formWrites = declared.filter(
  (destination) => !JSON_WRITE_IDS.has(destination.id),
);

/** Send `fields` as a browser form, with the cookies in `cookie`. */
const ask = (
  method: "GET" | "POST",
  path: string,
  cookie = "",
  fields: Record<string, string> = {},
): Promise<Page> => {
  const app = createApp(inProcess, cookie);
  return method === "POST" ? app.postRaw(path, fields) : app.get(path);
};

/** Whether an answer sends the visitor to the login page. */
const sendsToLogin = (answer: Page): boolean =>
  answer.status === 302 &&
  (answer.location === "/admin" ||
    (answer.location?.startsWith("/admin?return_url=") ?? false));

/** The routes whose answer to `method` fails `check`, by pattern. */
const failing = async (
  destinations: typeof declared,
  method: "GET" | "POST",
  check: (answer: Page) => boolean,
): Promise<string[]> => {
  const wrong: string[] = [];
  for (const destination of destinations) {
    const answer = await ask(method, oneServedPath(destination.pattern));
    if (!check(answer)) {
      wrong.push(`${method} ${destination.pattern} answered ${answer.status}`);
    }
  }
  return wrong;
};

describeWithEnv("the admin guards", { db: true }, () => {
  it("every admin page sends a visitor who is not logged in to the login page", async () => {
    const pages = declared.filter((one) => !JSON_READ_IDS.has(one.id));
    expect(await failing(pages, "GET", sendsToLogin)).toEqual([]);
  });

  it("every scanner JSON read refuses a visitor who is not logged in", async () => {
    const reads = declared.filter((one) => JSON_READ_IDS.has(one.id));
    expect(reads).toHaveLength(4);
    expect(
      await failing(reads, "GET", (answer) => answer.status === 401),
    ).toEqual([]);
  });

  it("every admin form sends a visitor who is not logged in to the login page", async () => {
    expect(await failing(formWrites, "POST", sendsToLogin)).toEqual([]);
  });

  it("a form sent without its origin is refused before the login check", async () => {
    const wrong: string[] = [];
    for (const destination of formWrites) {
      const path = oneServedPath(destination.pattern);
      const response = await inProcess(
        new Request(`http://localhost${path}`, { method: "POST" }),
      );
      await response.body?.cancel();
      if (response.status !== 400) {
        wrong.push(`POST ${destination.pattern} answered ${response.status}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  const classifyCsrfAnswer = (answer: {
    html: string;
    status: number;
  }): string =>
    answer.status === 403 && answer.html.includes("Invalid CSRF token")
      ? "refused"
      : answer.status === 404
        ? "absent"
        : `${answer.status}`;

  const LIVE_CSRF_WRITES = [
    "/admin/backup/create",
    "/admin/groups",
    "/admin/listing",
    "/admin/privacy/orphans",
    "/admin/settings",
    "/admin/settings/business-email",
    "/admin/site",
    "/admin/users",
  ] as const;

  it("every admin form refuses the owner's form when it carries a wrong token", async () => {
    // A path that takes no form answers 404.
    const app = createApp(inProcess);
    await app.logIn();
    const answers = new Map<string, string[]>();
    for (const destination of formWrites) {
      const answer = await ask(
        "POST",
        oneServedPath(destination.pattern),
        app.cookieHeader(),
        { csrfToken: "invalid-csrf-token" },
      );
      const kind = classifyCsrfAnswer(answer);
      answers.set(kind, [...(answers.get(kind) ?? []), destination.pattern]);
    }
    expect([...answers.keys()].sort()).toEqual(["absent", "refused"]);
    const refused = answers.get("refused") ?? [];
    for (const liveWrite of LIVE_CSRF_WRITES) {
      expect(refused, liveWrite).toContain(liveWrite);
    }
    expect(refused).not.toContain("/admin/update");
    expect(refused).not.toContain("/admin/built-sites/:id/update");
  });

  it("a bad CSRF token on a valid payload leaves state unchanged across guard paths", async () => {
    const app = createApp(inProcess);
    await app.logIn();
    const cases: readonly {
      action: string;
      checkPage: string;
      marker: string;
      payload: Record<string, string>;
    }[] = [
      {
        action: "/admin/settings/business-email",
        checkPage: "/admin/settings/emails",
        marker: "blocked-owner@example.test",
        payload: { businessEmail: "blocked-owner@example.test" },
      },
      {
        action: "/admin/groups",
        checkPage: "/admin/groups",
        marker: "Blocked Group Name",
        payload: { maxAttendees: "0", name: "Blocked Group Name" },
      },
      {
        action: "/admin/site",
        checkPage: "/admin/site",
        marker: "Blocked Site Title",
        payload: {
          homepageText: "Blocked body",
          websiteTitle: "Blocked Site Title",
        },
      },
    ];
    for (const entry of cases) {
      const refused = await app.postRaw(entry.action, {
        csrfToken: "invalid-csrf-token",
        ...entry.payload,
      });
      expect(refused.status, entry.action).toBe(403);
      expect((await app.get(entry.checkPage)).html, entry.action).not.toContain(
        entry.marker,
      );
    }
  });
});
