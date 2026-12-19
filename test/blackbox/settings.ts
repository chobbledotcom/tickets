/**
 * The steps that every test of an admin settings form shares: the owner logs
 * in, sends a form, and reads the page that the save leads to.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  ADMIN_FEATURES_BY_KEY,
  type AdminFeatureKey,
} from "#shared/admin-features.ts";
import { requireValue } from "#shared/required-value.ts";
import { type Api, createSessionApi } from "#test/blackbox/api.ts";
import {
  type App,
  createApp,
  type Fields,
  inProcess,
  type Page,
} from "#test/blackbox/driver.ts";
import { openApi, type Shop } from "#test/blackbox/seed.ts";
import {
  decodeEntities,
  pageRegion,
  pageText,
} from "#test-utils/test-browser/parsing.ts";

/** Clock override that places the site in read-only mode. */
export const READ_ONLY_ENV = {
  READ_ONLY_FROM: "2020-01-01T00:00:00.000Z",
} as const;

/** One settings form: where it shows, and where it sends. */
export interface SettingsForm {
  action: string;
  field: string;
  page: string;
}

export const CHOBBLE_CREDIT_FORM: SettingsForm = {
  action: "/admin/settings/promote-chobble-tickets",
  field: "chobbleCreditOnSite",
  page: "/admin/settings/promote-chobble-tickets",
};

export const chobbleCreditFields = ({
  emails,
  site,
}: {
  emails: boolean;
  site: boolean;
}): Fields => ({
  chobbleCreditInEmails: emails ? "true" : null,
  chobbleCreditOnSite: site ? "true" : null,
});

export const loggedIn = async (): Promise<App> => {
  const app = createApp(inProcess);
  await app.logIn();
  return app;
};

/** The owner sends the form from its page with these fields. */
export const send = (
  app: App,
  form: SettingsForm,
  fields: Fields,
): Promise<Page> => app.submit(form.page, fields, form.action);

/** The address that a save redirects to. */
export const redirectOf = (sent: Page): string => {
  expect(sent.status).toBe(302);
  if (sent.location === null) throw new Error("The save named no address.");
  return sent.location;
};

/** The page that a save redirects to, where its message shows. */
export const followed = (app: App, sent: Page): Promise<Page> =>
  app.get(redirectOf(sent));

/** Extract the numeric record id from a 302 redirect under `basePath/<id>`. */
export const idFromRedirect = (sent: Page, basePath: string): number => {
  const { pathname } = new URL(redirectOf(sent), "http://localhost");
  const escaped = basePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Number(
    requireValue(
      pathname.match(new RegExp(`^${escaped}/(\\d+)(?:/|$)`))?.[1],
      `Expected redirect under ${basePath}/<id>, got ${pathname}`,
    ),
  );
};

/** Assert a 302 redirect lands on exact `expectedPath`, follow it, and assert
 * `flash` appears inside the expected flash container (`div.success` or `div.error`). */
export const followTo = async (
  app: App,
  sent: Page,
  expectedPath: string,
  flash: string,
  kind: "error" | "success" = "success",
): Promise<Page> => {
  const location = redirectOf(sent);
  expect(new URL(location, "http://localhost").pathname).toBe(expectedPath);
  const page = await app.get(location);
  const text = pageText(pageRegion(page, `div.${kind}`, `${kind} flash`));
  expect(text.length).toBeGreaterThan(0);
  expect(text).toContain(flash);
  return page;
};

/** Open a cookie+CSRF session API client from a logged-in browser `app`. */
export const openSessionApi = async (app: App): Promise<Api> =>
  createSessionApi(app.target, app.cookieHeader(), await formToken(app));

/** Toggle an admin feature through `/admin/features/:slug`. */
export const toggleFeature = (
  app: App,
  csrfToken: string,
  key: AdminFeatureKey,
  enabled: boolean,
): Promise<Page> =>
  app.postRaw(`/admin/features/${ADMIN_FEATURES_BY_KEY[key].slug}`, {
    csrfToken,
    enabled: String(enabled),
  });

/** A record links to a feature tab exactly when the operator can open it. */
export const expectFeatureTab = async (
  app: App,
  path: string,
  enabled: boolean,
): Promise<Page> => {
  const record = path.slice(0, path.lastIndexOf("/"));
  const overview = await app.get(record);
  expect(overview.status, record).toBe(200);
  expect(overview.html.includes(`href="${path}"`), path).toBe(enabled);
  const tab = await app.get(path);
  expect(tab.status, path).toBe(enabled ? 200 : 404);
  return tab;
};

/** Open a logged-in shop with only `apiKeys` enabled, returning its API client and CSRF token. */
export const openBareApiShop = async (): Promise<
  Shop & { csrfToken: string }
> => {
  const app = await loggedIn();
  return { api: await openApi(app), app, csrfToken: await formToken(app) };
};

/** The form sent with a token that the page did not give. */
export const sendWithWrongToken = (
  app: App,
  form: SettingsForm,
  value: string,
): Promise<Page> =>
  send(app, form, { csrfToken: "invalid-csrf-token", [form.field]: value });

/** The answer to the form sent by a visitor who is not logged in. */
export const sendLoggedOut = (
  form: SettingsForm,
  value: string,
): Promise<Page> =>
  createApp(inProcess).postRaw(form.action, { [form.field]: value });

/** Read a live signed CSRF token from a form on `path`. */
export const formToken = async (
  app: App,
  path = "/admin/settings/payment",
): Promise<string> => boxText((await app.get(path)).html, "csrfToken");

/** The page after the owner sends the form with these fields and follows the
 * redirect. The message of the save shows on it. */
export const pageAfter = async (
  app: App,
  form: Pick<SettingsForm, "action" | "page">,
  fields: Fields,
): Promise<string> =>
  (await followed(app, await app.submit(form.page, fields, form.action))).html;

export const activityLog = async (app: App): Promise<string> =>
  (await app.get("/admin/log")).html;

/** The text that the page holds in the box named `field`. */
export const boxText = (html: string, field: string): string => {
  const area = html.match(
    new RegExp(`<textarea\\b[^>]*name="${field}"[^>]*>([\\s\\S]*?)</textarea>`),
  );
  if (area !== null)
    return decodeEntities(area.slice(1).join("").replace(/^\n/, ""));
  const input = html.match(new RegExp(`<input\\b[^>]*name="${field}"[^>]*>`));
  if (input === null) throw new Error(`The page shows no box "${field}".`);
  return decodeEntities(input[0].match(/\svalue="([^"]*)"/)?.[1] ?? "");
};

/** The input tags of `html` named `field`. */
export const inputsNamed = (html: string, field: string): string[] =>
  (html.match(/<input\b[^>]*>/gi) ?? []).filter((tag) =>
    tag.includes(`name="${field}"`),
  );

export const isTicked = (tag: string): boolean =>
  /\schecked(?=[\s>=/])/.test(tag);

/** Whether the page shows the one box named `field` as ticked. */
export const boxTicked = (html: string, field: string): boolean => {
  const [box, ...more] = inputsNamed(html, field);
  if (box === undefined || more.length > 0) {
    throw new Error(`The page does not show one box for "${field}".`);
  }
  return isTicked(box);
};

/** The two tests that every settings form owes: a wrong token and a visitor
 * who is not logged in both change nothing. `shown` reads the saved value
 * from the page of the form, and `start` is the value of a new site. `owner`
 * logs in, and first does what the page needs to show the form. */
export const testFormGuards = (
  form: SettingsForm,
  value: string,
  shown: (app: App) => Promise<unknown>,
  start: unknown,
  owner: () => Promise<App> = loggedIn,
): void => {
  it("a form with a wrong token is refused and changes nothing", async () => {
    const app = await owner();
    const refused = await sendWithWrongToken(app, form, value);
    expect(refused.status).toBe(403);
    expect(refused.html).toContain("Invalid CSRF token");
    expect(await shown(app)).toEqual(start);
  });

  it("a visitor who is not logged in is sent to the login and changes nothing", async () => {
    const response = await sendLoggedOut(form, value);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/admin");
    expect(await shown(await owner())).toEqual(start);
  });
};
