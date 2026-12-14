/** Shared black-box helpers for the admin and public news test suites. */

import { requireValue } from "#shared/required-value.ts";
import {
  type App,
  createApp,
  type Fields,
  inProcess,
} from "#test/blackbox/driver.ts";
import { boxText, followed, redirectOf } from "#test/blackbox/settings.ts";

export const ADMIN_NEWS = "/admin/site/news";

/** Create a news post through the admin form and return its id, slug, and edit page. */
export const createNewsPostForm = async (app: App, fields: Fields) => {
  const sent = await app.submit(`${ADMIN_NEWS}/new`, fields, ADMIN_NEWS);
  const landed = await followed(app, sent);
  const id = Number(
    requireValue(
      /\/admin\/site\/news\/(\d+)\/edit/.exec(redirectOf(sent)),
      "news create redirect id",
    )[1],
  );
  return { id, landed, slug: boxText(landed.html, "slug") };
};

/** Send a raw authenticated POST to a path with no live form, preserving cookies. */
export const postRawForm = async (
  app: App,
  path: string,
  csrfToken: string,
  fields: Record<string, string>,
) => {
  const response = await inProcess(
    new Request(`http://localhost${path}`, {
      body: new URLSearchParams({ csrfToken, ...fields }),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie: app.cookieHeader(),
        host: "localhost",
        origin: "http://localhost",
      },
      method: "POST",
    }),
  );
  const flashCookies = response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0]);
  const followApp = createApp(
    inProcess,
    [app.cookieHeader(), ...flashCookies].filter(Boolean).join("; "),
  );
  return { followApp, response };
};
