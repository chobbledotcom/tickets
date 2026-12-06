/**
 * Every admin address keeps out a visitor who is not logged in, and every
 * admin write refuses a form that carries a wrong token. The addresses come
 * from the admin surface, so a new route is asked as soon as it is declared.
 */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { ADMIN_SURFACE, oneServedPath } from "#shared/admin-surface.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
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
const ask = async (
  method: "GET" | "POST",
  path: string,
  cookie = "",
  fields: Record<string, string> = {},
): Promise<{ location: string | null; status: number; text: string }> => {
  const response = await inProcess(
    new Request(`http://localhost${path}`, {
      body: method === "POST" ? new URLSearchParams(fields).toString() : null,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        host: "localhost",
        origin: "http://localhost",
        ...(cookie === "" ? {} : { cookie }),
      },
      method,
    }),
  );
  return {
    location: response.headers.get("location"),
    status: response.status,
    text: await response.text(),
  };
};

/** Whether an answer sends the visitor to the login page. */
const sendsToLogin = (answer: {
  location: string | null;
  status: number;
}): boolean =>
  answer.status === 302 &&
  (answer.location === "/admin" ||
    (answer.location?.startsWith("/admin?return_url=") ?? false));

/** The routes whose answer to `method` fails `check`, by pattern. */
const failing = async (
  destinations: typeof declared,
  method: "GET" | "POST",
  check: (answer: Awaited<ReturnType<typeof ask>>) => boolean,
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
  test("every admin page sends a visitor who is not logged in to the login page", async () => {
    const pages = declared.filter((one) => !JSON_READ_IDS.has(one.id));
    expect(await failing(pages, "GET", sendsToLogin)).toEqual([]);
  });

  test("every scanner JSON read refuses a visitor who is not logged in", async () => {
    const reads = declared.filter((one) => JSON_READ_IDS.has(one.id));
    expect(reads).toHaveLength(4);
    expect(
      await failing(reads, "GET", (answer) => answer.status === 401),
    ).toEqual([]);
  });

  test("every admin form sends a visitor who is not logged in to the login page", async () => {
    expect(await failing(formWrites, "POST", sendsToLogin)).toEqual([]);
  });

  test("a form sent without its origin is refused before the login check", async () => {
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

  test("every admin form refuses the owner's form when it carries a wrong token", async () => {
    // A path that takes no form answers 404, and the count of refusals pins
    // that the paths which take one still do.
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
      const kind =
        answer.status === 403 && answer.text.includes("Invalid CSRF token")
          ? "refused"
          : answer.status === 404
            ? "absent"
            : `${answer.status}`;
      answers.set(kind, [...(answers.get(kind) ?? []), destination.pattern]);
    }
    expect([...answers.keys()].sort()).toEqual(["absent", "refused"]);
    expect(answers.get("refused")).toHaveLength(208);
  });
});
