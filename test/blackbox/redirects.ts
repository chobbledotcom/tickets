/**
 * The steps that every redirect test shares: the owner adds and deletes
 * redirects on the redirect pages, a visitor asks for a page, and the advanced
 * settings page says how many redirects exist.
 */

import { expect } from "@std/expect";
import {
  type App,
  createApp,
  inProcess,
  type Page,
} from "#test/blackbox/driver.ts";
import { errorOn, recordRows } from "#test/blackbox/record-pages.ts";
import { followed } from "#test/blackbox/settings.ts";
import { cellText } from "#test-utils/test-browser/parsing.ts";

export const LIST = "/admin/redirects";

/** The owner adds one redirect through the add page, and the page that the
 *  save lands on. */
export const addRedirect = async (
  app: App,
  fromPath: string,
  toUrl: string,
): Promise<Page> =>
  followed(app, await app.submit(`${LIST}/new`, { fromPath, toUrl }, LIST));

/** The text of the error that a refused add shows on the add page. */
export const refusalOf = (page: Page): string => {
  expect(page.status).toBe(200);
  const error = errorOn(page);
  expect(error).not.toBeUndefined();
  return error!;
};

/** The message that the add page shows after the owner sends an add that the
 *  rules refuse. */
export const refusedWith = async (
  app: App,
  fromPath: string,
  toUrl: string,
): Promise<string> => {
  const sent = await app.submit(`${LIST}/new`, { fromPath, toUrl }, LIST);
  expect(sent.location).toMatch(/^\/admin\/redirects\/new\?flash=/);
  return refusalOf(await followed(app, sent));
};

/** The message of each refused add, one add after the other. */
export const refusalsOf = async (
  app: App,
  pairs: readonly (readonly [string, string, ...unknown[]])[],
): Promise<string[]> => {
  const said: string[] = [];
  for (const [fromPath, toUrl] of pairs) {
    said.push(await refusedWith(app, fromPath, toUrl));
  }
  return said;
};

/** The rows of the redirect list: each from page with its to page. */
export const listedRedirects = async (app: App): Promise<[string, string][]> =>
  recordRows(await app.get(LIST)).map(({ cells: [from, to] }) => [
    cellText(from!),
    cellText(to!),
  ]);

/** The id of the redirect that leaves `fromPath`, read off its delete link in
 *  the list. */
export const idOf = async (app: App, fromPath: string): Promise<number> => {
  const rows = recordRows(await app.get(LIST));
  const match = rows.find(({ cells }) => cellText(cells[0]!) === fromPath);
  expect(match).not.toBeUndefined();
  const ids = Array.from(match!.row.querySelectorAll("a[href]")).flatMap(
    (link) => {
      const id = link
        .getAttribute("href")!
        .match(/^\/admin\/redirects\/(\d+)\/delete$/);
      return id && link.closest("tr") === match!.row ? [Number(id[1])] : [];
    },
  );
  expect(ids).toHaveLength(1);
  return ids[0]!;
};

/** A visitor with no cookies asks for a page, as a browser does. */
export const visit = (path: string, method = "GET"): Promise<Response> =>
  inProcess(
    new Request(`http://localhost${path}`, {
      headers: { host: "localhost" },
      method,
      redirect: "manual",
    }),
  );

/** The owner logs in and adds each redirect, as [from page, to page]. */
export const shopWith = async (
  ...redirects: readonly (readonly [string, string])[]
): Promise<App> => {
  const app = createApp(inProcess);
  await app.logIn();
  for (const [from, to] of redirects) await addRedirect(app, from, to);
  return app;
};

/** Where a visitor to `path` is sent: the status and the location. */
export const sentFrom = async (
  path: string,
  method = "GET",
): Promise<[number, string | null]> => {
  const answer = await visit(path, method);
  return [answer.status, answer.headers.get("location")];
};

/** The owner sends the delete form of the redirect that leaves `from`. */
export const deleteRedirect = async (
  app: App,
  from: string,
  confirm = from,
): Promise<Page> =>
  app.submit(`${LIST}/${await idOf(app, from)}/delete`, {
    confirmIdentifier: confirm,
  });

/** The owner sees no redirect on the list. */
export const expectNoRedirects = async (app: App): Promise<void> => {
  expect(await listedRedirects(app)).toEqual([]);
};
