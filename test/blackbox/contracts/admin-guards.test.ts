/**
 * Every admin address keeps out a visitor who is not logged in.
 * The role matrix checks each registered form POST. These cases also
 * check the saved records after a refusal and a valid submission.
 */

import { mapValues } from "@std/collections/map-values";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { ADMIN_SURFACE, oneServedPath } from "#shared/admin-surface.ts";
import { createApp, inProcess, type Page } from "#test/blackbox/driver.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import {
  boxText,
  followTo,
  formToken,
  loggedIn,
  redirectOf,
  toggleFeature,
} from "#test/blackbox/settings.ts";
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

/** The scanner's JSON routes refuse a form body with 415 before they look at
 * the session. */
const JSON_WRITE_IDS = new Set(["groupScan", "listingScan"]);

const declared = Object.values(ADMIN_SURFACE.destinations).filter(
  (destination) => !PUBLIC_IDS.has(destination.id),
);

const formPages = declared.filter(
  ({ id }) => !JSON_WRITE_IDS.has(id) && !JSON_READ_IDS.has(id),
);

/** Ask as a visitor without a session. */
const ask = (method: "GET" | "POST", path: string): Promise<Page> => {
  const app = createApp(inProcess);
  return method === "POST" ? app.postRaw(path) : app.get(path);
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
    expect(await failing(formPages, "GET", sendsToLogin)).toEqual([]);
  });

  it("every scanner JSON read refuses a visitor who is not logged in", async () => {
    const reads = declared.filter((one) => JSON_READ_IDS.has(one.id));
    expect(reads).toHaveLength(4);
    expect(
      await failing(reads, "GET", (answer) => answer.status === 401),
    ).toEqual([]);
  });

  it("refuses POST on read-only scanner routes before the media check", async () => {
    const reads = declared.filter((one) => JSON_READ_IDS.has(one.id));
    const getOnly = (answer: Page) =>
      answer.status === 405 && answer.headers.get("allow") === "GET";
    expect(await failing(reads, "POST", getOnly)).toEqual([]);
  });

  it("refuses form data on scanner JSON routes before the login check", async () => {
    const routes = declared.filter((one) => JSON_WRITE_IDS.has(one.id));
    const postOnly = (answer: Page) =>
      answer.status === 405 && answer.headers.get("allow") === "POST";
    expect(await failing(routes, "GET", postOnly)).toEqual([]);
    expect(
      await failing(routes, "POST", (answer) => answer.status === 415),
    ).toEqual([]);
  });

  it("every admin form sends a visitor who is not logged in to the login page", async () => {
    expect(await failing(formPages, "POST", sendsToLogin)).toEqual([]);
  });

  it("checks the session before it names methods on protected pages", async () => {
    const wrong: string[] = [];
    for (const destination of formPages) {
      const path = oneServedPath(destination.pattern);
      const response = await inProcess(
        new Request(`http://localhost${path}`, { method: "POST" }),
      );
      await response.body?.cancel();
      if (response.status !== 302 || response.headers.has("allow")) {
        wrong.push(`POST ${destination.pattern} answered ${response.status}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  const badToken = { csrfToken: "invalid-csrf-token" };

  it("keeps saved settings and homepage fields after a bad token", async () => {
    const app = await loggedIn();
    await toggleFeature(app, await formToken(app), "site", true);
    const forms: readonly {
      page: string;
      action: string;
      saved: Record<string, string>;
      changed: Record<string, string>;
    }[] = [
      {
        action: "/admin/settings/business-email",
        changed: { businessEmail: "other@example.test" },
        page: "/admin/settings/emails",
        saved: { businessEmail: "owner@example.test" },
      },
      {
        action: "/admin/site",
        changed: { homepageText: "Next body", websiteTitle: "Next title" },
        page: "/admin/site",
        saved: { homepageText: "First body", websiteTitle: "First title" },
      },
    ];
    for (const { action, page, saved, changed } of forms) {
      const read = async () => {
        const answer = await app.get(page);
        expect(answer.status, page).toBe(200);
        return mapValues(saved, (_, name) => boxText(answer.html, name));
      };
      redirectOf(await app.submit(page, saved, action));
      const refused = await app.postRaw(action, { ...changed, ...badToken });
      expect(refused.status, action).toBe(403);
      expect(await read()).toEqual(saved);
      redirectOf(await app.submit(page, changed, action));
      expect(await read()).toEqual(changed);
    }
  });

  it("refuses group and multipart listing creation before any write", async () => {
    const app = await loggedIn();
    const tokens = [
      badToken.csrfToken,
      await formToken(createApp(inProcess), "/admin/login"),
      await formToken(await loggedIn(), "/admin/logout"),
    ];
    for (const { action, page, list, fields } of [
      {
        action: "/admin/groups",
        fields: { maxAttendees: "10", name: "Guard Group" },
        list: "/admin/groups",
        page: "/admin/groups/new",
      },
      {
        action: "/admin/listing",
        fields: { maxAttendees: "10", name: "Guard Listing", unitPrice: "0" },
        list: "/admin/listings",
        page: "/admin/listing/new?template=custom",
      },
    ]) {
      const form = await app.get(page);
      for (const csrfToken of tokens) {
        const refused = await app.submitPage(form, action, {
          ...fields,
          csrfToken,
        });
        expect(refused.status, action).toBe(403);
        expect(refused.html).not.toContain(fields.name);
        expect(refused.location).toBeNull();
      }
      const before = await app.get(list);
      expect(before.status, list).toBe(200);
      expect(before.html, list).not.toContain(fields.name);
      redirectOf(await app.submitPage(form, action, fields));
      expect((await app.get(list)).html, list).toContain(fields.name);
    }
  });

  it("keeps a booked contact until the owner submits a valid erasure", async () => {
    const owner = await loggedIn();
    const listing = await addListing(await openApi(owner), {
      fields: "email",
      max_attendees: 10,
      name: "Privacy Workshop",
    });
    const email = "guest@example.test";
    const booked = await createApp(inProcess).submit(
      `/ticket/${listing.slug}`,
      {
        email,
        name: "Guest",
        [`quantity${listing.id}`]: "1",
      },
    );
    expect(redirectOf(booked)).toContain("/ticket/reserved");
    const action = "/admin/privacy/erase";
    const fields = { contactType: "email", identifier: email };
    const refused = await owner.postRaw(action, { ...fields, ...badToken });
    expect(refused.status).toBe(403);
    const erased = await owner.submit("/admin/privacy", fields, action);
    await followTo(
      owner,
      erased,
      "/admin/privacy",
      "Deleted that contact's record.",
    );
  });
});
