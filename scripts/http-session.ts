/**
 * Shared cookie-holding HTTP session and form-field overrides used by the
 * preview site client, the black-box test driver, and TestBrowser.
 */

import { stateCell } from "#scripts/fp.ts";

/** Send one request and return its response without following redirects. */
export type Send = (request: Request) => Promise<Response>;

/** Form field overrides by name: replace with a string, repeat with an array,
 * or drop with null (as an unticked checkbox). */
export type FormFields = Record<string, string | readonly string[] | null>;

/** A cookie-holding HTTP session against one origin. */
export interface HttpSession {
  /** The `cookie` header value that the session now sends. */
  cookieHeader(): string;
  /** A copy of the cookies currently in the jar. */
  cookies(): Map<string, string>;
  /** Send one request with the session's cookies and remember response cookies. */
  send(path: string, init?: RequestInit): Promise<Response>;
}

/** Options for `createHttpSession`. */
export interface HttpSessionOptions {
  /** Initial `cookie` header value (for example `"a=1; b=2"`). */
  cookie?: string;
  /** Headers added to every outgoing request (for example `{ host: "localhost" }`). */
  defaultHeaders?: Record<string, string>;
  /** Redirect mode passed to `Request` (for example `"manual"`). */
  redirect?: RequestRedirect;
}

const parseCookiePair = (pair: string): [string, string] => {
  const at = pair.indexOf("=");
  return [pair.slice(0, at), pair.slice(at + 1)];
};

const initialJar = (cookie: string): ReadonlyMap<string, string> =>
  new Map(cookie === "" ? [] : cookie.split("; ").map(parseCookiePair));

/** Keep each cookie that a response sets, and drop each that it clears or expires. */
const updatedCookies = (
  jar: ReadonlyMap<string, string>,
  response: Response,
): Map<string, string> => {
  const changes = new Map<string, string | null>(
    response.headers
      .getSetCookie()
      .flatMap((line): [string, string | null][] => {
        const [pair = "", ...attributes] = line.split(";");
        const at = pair.indexOf("=");
        if (at <= 0) return [];
        const name = pair.slice(0, at);
        const value = pair.slice(at + 1);
        const cleared =
          value === "" ||
          attributes.some((part) => /^\s*max-age=0\s*$/i.test(part));
        return [[name, cleared ? null : value]];
      }),
  );
  return new Map(
    [...new Map<string, string | null>([...jar, ...changes])].flatMap(
      ([name, value]) => (value === null ? [] : [[name, value] as const]),
    ),
  );
};

const formatCookieHeader = (jar: ReadonlyMap<string, string>): string =>
  [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

/** Create a cookie-holding HTTP session against `origin`. */
export const createHttpSession = (
  origin: string,
  send: Send,
  options: HttpSessionOptions = {},
): HttpSession => {
  const jar = stateCell<ReadonlyMap<string, string>>(
    initialJar(options.cookie ?? ""),
  );
  const cookieHeader = (): string => formatCookieHeader(jar.get());
  const defaultHeaders = Object.entries(options.defaultHeaders ?? {});

  return {
    cookieHeader,
    cookies: () => new Map(jar.get()),
    send: async (path, init = {}) => {
      const headers = new Headers(init.headers);
      for (const [name, value] of defaultHeaders) headers.set(name, value);
      const currentCookies = cookieHeader();
      if (currentCookies !== "") headers.set("cookie", currentCookies);
      const response = await send(
        new Request(`${origin}${path}`, {
          ...init,
          headers,
          ...(options.redirect === undefined
            ? {}
            : { redirect: options.redirect }),
        }),
      );
      jar.update((latest) => updatedCookies(latest, response));
      return response;
    },
  };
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

/** Replace named form entries in browser order, dropping nulls and appending new names. */
export const applyFormFields = (
  entries: readonly [string, string][],
  fields: FormFields,
): [string, string][] => {
  const ownFields = new Map(Object.entries(fields));
  const known = new Set(entries.map(([name]) => name));
  const replaced = entries.flatMap(
    ([name, value], index): [string, string][] => {
      const field = ownFields.get(name);
      if (field === undefined) return [[name, value]];
      const firstAt = entries.findIndex(([entryName]) => entryName === name);
      return firstAt === index ? fieldEntries(name, field) : [];
    },
  );
  const added = [...ownFields].flatMap(([name, value]) =>
    known.has(name) ? [] : fieldEntries(name, value),
  );
  return [...replaced, ...added];
};
