/**
 * The driver for black-box tests: a visitor who knows the app only by its
 * addresses, its pages, and its forms.
 *
 * A black-box test imports this file and nothing from `src/` (see "Keep tests
 * on the public surface" in AGENTS.md). It reads pages as HTML, sends the
 * form that the page offers, and keeps the cookies that the app sets. The
 * target decides where requests go: into the handler of this process, or over
 * HTTP to a running app.
 */

import { handleRequest } from "#routes";
import {
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
} from "#test-utils/internal.ts";
import {
  selectedEntries,
  selectForRequest,
} from "#test-utils/test-browser/pressing.ts";
import { postForm } from "#test-utils/test-browser/submission.ts";

/** Where one request goes. */
export type Target = (request: Request) => Promise<Response>;

/** What a visitor sees after one request. A redirect is not followed. */
export interface Page {
  headers: Headers;
  readonly html: string;
  /** The address that a redirect names, or null. */
  location: string | null;
  status: number;
}

/** The fields to send, by name. They replace what the form holds. A null
 * leaves the field out, as a browser does for a box that is not ticked. An
 * array sends one entry per value, as a browser does for multiple checkboxes. */
export type Fields = Record<string, string | readonly string[] | null>;

export interface App {
  /** The `cookie` header value that the visitor now sends. */
  cookieHeader(): string;
  get(path: string): Promise<Page>;
  /** Log in as the owner through the login form. */
  logIn(username?: string, password?: string): Promise<Page>;
  /** Send a multipart form POST straight to `path`, preserving session and flash cookies. */
  postMultipart(path: string, body: FormData): Promise<Page>;
  /** Send a form POST straight to `path` without loading a page first. Carries
   * the visitor's cookies, remembers response cookies, and sends same-origin. */
  postRaw(path: string, fields?: Fields): Promise<Page>;
  /** Open `path`, fill the form that the page offers, and send it. `form`
   * names the form by its action, and defaults to `path`. */
  submit(path: string, fields?: Fields, form?: string): Promise<Page>;
  submitPage(page: Page, action: string, fields?: Fields): Promise<Page>;
  /** The target that this visitor sends to. */
  readonly target: Target;
}

/** Send requests to the handler in this process. */
export const inProcess: Target = (request) => handleRequest(request);

/** Send requests over HTTP to the app at `origin`. */
export const overHttp =
  (origin: string): Target =>
  async (request) => {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.delete("host");
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    return await fetch(new URL(`${url.pathname}${url.search}`, origin), {
      body: hasBody ? await request.arrayBuffer() : null,
      headers,
      method: request.method,
      redirect: "manual",
    });
  };

/** Keep each cookie that a response sets, and drop each that it expires. */
const rememberCookies = (
  jar: Map<string, string>,
  response: Response,
): void => {
  for (const line of response.headers.getSetCookie()) {
    const [pair = "", ...attributes] = line.split(";");
    const at = pair.indexOf("=");
    const name = pair.slice(0, at);
    if (attributes.some((part) => /^\s*max-age=0\s*$/i.test(part))) {
      jar.delete(name);
    } else {
      jar.set(name, pair.slice(at + 1));
    }
  }
};

/** Expand one field override into the entries a browser sends for it. */
const fieldEntries = (
  name: string,
  value: string | readonly string[] | null,
): [string, string][] =>
  value === null
    ? []
    : Array.isArray(value)
      ? value.map((item): [string, string] => [name, item])
      : [[name, value as string]];

/** The entries of a form with each named field replaced, in browser order. */
const withFields = (
  entries: [string, string][],
  fields: Fields,
): [string, string][] => {
  const known = new Set(entries.map(([name]) => name));
  const replaced = entries.flatMap(
    ([name, value], index): [string, string][] => {
      const field = fields[name];
      if (field === undefined) return [[name, value]];
      const firstAt = entries.findIndex(([entryName]) => entryName === name);
      return firstAt === index ? fieldEntries(name, field) : [];
    },
  );
  const added = Object.entries(fields).flatMap(([name, value]) =>
    known.has(name) ? [] : fieldEntries(name, value),
  );
  return [...replaced, ...added];
};

/** A visitor with no cookies, or with the cookie header `cookie`. */
export const createApp = (target: Target, cookie = ""): App => {
  const jar = new Map<string, string>(
    cookie === ""
      ? []
      : cookie.split("; ").map((pair): [string, string] => {
          const at = pair.indexOf("=");
          return [pair.slice(0, at), pair.slice(at + 1)];
        }),
  );
  const cookieHeader = (): string =>
    [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

  const send = async (path: string, init: RequestInit = {}): Promise<Page> => {
    const headers = new Headers(init.headers);
    headers.set("host", "localhost");
    if (jar.size > 0) headers.set("cookie", cookieHeader());
    const response = await target(
      new Request(`http://localhost${path}`, { ...init, headers }),
    );
    rememberCookies(jar, response);
    return {
      headers: response.headers,
      html: await response.text(),
      location: response.headers.get("location"),
      status: response.status,
    };
  };

  const get = (path: string): Promise<Page> => send(path);

  const postMultipart = (path: string, body: FormData): Promise<Page> =>
    send(path, {
      body,
      headers: { origin: "http://localhost" },
      method: "POST",
    });

  const postRaw = (path: string, fields: Fields = {}): Promise<Page> => {
    const entries = Object.entries(fields).flatMap(([name, value]) =>
      fieldEntries(name, value),
    );
    return send(path, {
      body: new URLSearchParams(entries).toString(),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "http://localhost",
      },
      method: "POST",
    });
  };

  const submitPage = async (
    page: Page,
    action: string,
    fields: Fields = {},
  ): Promise<Page> => {
    const selected = selectForRequest(page, action);
    const params = new URLSearchParams(
      withFields(selectedEntries(selected), fields),
    );
    return await send(selected.action, postForm(selected, params));
  };

  const submit = async (path: string, fields?: Fields, action = path) =>
    submitPage(await get(path), action, fields);

  return {
    cookieHeader,
    get,
    logIn: (username = TEST_ADMIN_USERNAME, password = TEST_ADMIN_PASSWORD) =>
      submit("/admin/", { password, username }, "/admin/login"),
    postMultipart,
    postRaw,
    submit,
    submitPage,
    target,
  };
};
