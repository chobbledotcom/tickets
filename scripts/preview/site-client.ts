/**
 * A visitor to a running site, for the steps that set up a new preview. It
 * keeps the cookies that the site sets, reads the forms that a page offers,
 * and sends them back with named fields replaced. It does not follow a
 * redirect: the caller reads the address that the site names.
 */

import { hasOwnKey, stateCell } from "#scripts/fp.ts";
import { decodeHtmlEntities } from "#shared/html-entities.ts";
import { requireValue } from "#shared/required-value.ts";

export type Send = (request: Request) => Promise<Response>;

/** What one request gave back. `location` is null when the answer names no
 * address. */
export type Page = { html: string; location: string | null; status: number };

/** The fields to send, by name. A field replaces what the form holds. A null
 * leaves the field out, as a browser does for a box that is not ticked. */
export type Fields = Record<string, string | null>;

/** What one JSON request gave back. The body is parsed JSON, or null when the
 * site answered with no body. */
type JsonAnswer = { body: unknown; status: number };

export interface SiteClient {
  /** Read the CSRF token from a form on the page at `path`. */
  csrfToken(path: string): Promise<string>;
  get(path: string): Promise<Page>;
  /** Send a JSON request with the cookies this visitor holds. */
  json(
    method: "DELETE" | "GET" | "POST" | "PUT",
    path: string,
    body?: unknown,
    csrfToken?: string,
  ): Promise<JsonAnswer>;
  /** Open `path`, find the form with this `action` on it, and send it. The
   * action defaults to `path`. */
  submit(path: string, fields: Fields, action?: string): Promise<Page>;
  /** Send the form in `html`. Extra entries add choices to a checkbox group
   * without a change to the choices that the form already holds. */
  submitHtml(
    html: string,
    fields: Fields,
    action: string,
    ...extra: [string, string][]
  ): Promise<Page>;
}

const FORM_PATTERN = /<form\b[^>]*>[\s\S]*?<\/form>/gi;
const INPUT_PATTERN = /<input\b[^>]*>/gi;
const SKIPPED_INPUT_TYPES = ["button", "file", "image", "reset", "submit"];
const TICKED_INPUT_TYPES = ["checkbox", "radio"];

/** The value of one attribute of a tag, or undefined when the tag has none. */
const attributeOf = (tag: string, name: string): string | undefined =>
  tag.match(new RegExp(`\\s${name}="([^"]*)"`, "i"))?.[1];

const hasFlag = (tag: string, name: string): boolean =>
  new RegExp(`\\s${name}(?=[\\s/>=])`, "i").test(tag);

const actionOf = (form: string): string | undefined =>
  form.match(/<form\b[^>]*\saction="([^"]*)"/i)?.[1];

const formsIn = (html: string): string[] => html.match(FORM_PATTERN) ?? [];

/** The form of the page that posts to `action`, or null when the page has none. */
const findFormOrNull = (html: string, action: string): string | null =>
  formsIn(html).find((form) => actionOf(form) === action) ?? null;

/** The form of the page that posts to `action`. A miss lists the actions that
 * the page does offer. */
const formWithAction = (html: string, action: string): string => {
  const found = findFormOrNull(html, action);
  if (found !== null) return found;
  const offered = formsIn(html)
    .map((form) => actionOf(form) ?? "(none)")
    .join(", ");
  throw new Error(
    `The page offers no form with action "${action}". Forms: ${offered || "none"}.`,
  );
};

/** What a browser sends for each input of a form that it would send. */
const inputEntries = (form: string): [string, string][] =>
  (form.match(INPUT_PATTERN) ?? []).flatMap((tag): [string, string][] => {
    const name = attributeOf(tag, "name");
    const type = (attributeOf(tag, "type") ?? "text").toLowerCase();
    if (name === undefined || hasFlag(tag, "disabled")) return [];
    if (SKIPPED_INPUT_TYPES.includes(type)) return [];
    const ticked = TICKED_INPUT_TYPES.includes(type);
    if (ticked && !hasFlag(tag, "checked")) return [];
    const value = attributeOf(tag, "value") ?? (ticked ? "on" : "");
    return [[decodeHtmlEntities(name), decodeHtmlEntities(value)]];
  });

/** The entries a browser would send for the form with `action`, or null when
 * the page offers no such form. */
export const formEntriesOrNull = (
  html: string,
  action: string,
): [string, string][] | null => {
  const form = findFormOrNull(html, action);
  return form === null ? null : inputEntries(form);
};

/** The entries for the form with `action`, throwing if the page lacks it. */
export const formEntries = (html: string, action: string): [string, string][] =>
  requireValue(formEntriesOrNull(html, action), `No form for ${action}.`);

/** Fetch an HTML page and throw unless the site answers 200. */
export const readPage = async (
  client: SiteClient,
  path: string,
): Promise<string> => {
  const { html, status } = await client.get(path);
  if (status !== 200) throw new Error(`Cannot open ${path} (${status}).`);
  return html;
};

/** The decoded CSRF token from an input on `html`, or null when absent. */
export const csrfTokenOrNull = (html: string): string | null => {
  const tag = (html.match(INPUT_PATTERN) ?? []).find(
    (input) => attributeOf(input, "name") === "csrfToken",
  );
  const value = tag === undefined ? undefined : attributeOf(tag, "value");
  return value === undefined ? null : decodeHtmlEntities(value);
};

/** The entries with each named field replaced, and the new names added. */
const withFields = (
  entries: [string, string][],
  fields: Fields,
  extra: [string, string][],
): [string, string][] => {
  const known = new Set(entries.map(([name]) => name));
  const replaced = entries.map(([name, value]): [string, string | null] => [
    name,
    hasOwnKey(fields, name) ? fields[name]! : value,
  ]);
  const added = Object.entries(fields).filter(([name]) => !known.has(name));
  return [...replaced, ...added, ...extra].filter(
    (entry): entry is [string, string] => entry[1] !== null,
  );
};

/** Keep each cookie that a response sets, and drop each that it expires. */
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
        const expired = attributes.some((part) =>
          /^\s*max-age=0\s*$/i.test(part),
        );
        return [[name, expired ? null : pair.slice(at + 1)]];
      }),
  );
  return new Map(
    [...new Map<string, string | null>([...jar, ...changes])].flatMap(
      ([name, value]) => (value === null ? [] : [[name, value] as const]),
    ),
  );
};

export const createSiteClient = (origin: string, send: Send): SiteClient => {
  const jar = stateCell<ReadonlyMap<string, string>>(new Map());

  const perform = async (
    path: string,
    init: RequestInit,
  ): Promise<Response> => {
    const currentJar = jar.get();
    const headers = new Headers(init.headers);
    if (currentJar.size > 0) {
      headers.set(
        "cookie",
        [...currentJar].map(([name, value]) => `${name}=${value}`).join("; "),
      );
    }
    const response = await send(
      new Request(`${origin}${path}`, { ...init, headers }),
    );
    jar.update((latest) => updatedCookies(latest, response));
    return response;
  };

  const request = async (path: string, init: RequestInit): Promise<Page> => {
    const response = await perform(path, init);
    return {
      html: await response.text(),
      location: response.headers.get("location"),
      status: response.status,
    };
  };

  const submitHtml: SiteClient["submitHtml"] = (
    html,
    fields,
    action,
    ...extra
  ) => {
    const form = formWithAction(html, action);
    if (/<form\b[^>]*\senctype="multipart\/form-data"/i.test(form)) {
      throw new Error(`The form with action "${action}" needs multipart.`);
    }
    return request(action, {
      body: new URLSearchParams(
        withFields(inputEntries(form), fields, extra),
      ).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      method: "POST",
    });
  };

  return {
    csrfToken: async (path) => {
      const token = csrfTokenOrNull((await request(path, {})).html);
      if (token === null) {
        throw new Error(`The page ${path} offers no CSRF token.`);
      }
      return token;
    },
    get: (path) => request(path, {}),
    json: async (method, path, body, csrfToken) => {
      const tokenHeader =
        csrfToken === undefined ? {} : { "x-csrf-token": csrfToken };
      const response = await perform(
        path,
        body === undefined
          ? { headers: tokenHeader, method }
          : {
              body: JSON.stringify(body),
              headers: { ...tokenHeader, "content-type": "application/json" },
              method,
            },
      );
      const text = await response.text();
      return {
        body: text === "" ? null : JSON.parse(text),
        status: response.status,
      };
    },
    submit: async (path, fields, action = path) =>
      submitHtml((await request(path, {})).html, fields, action),
    submitHtml,
  };
};
