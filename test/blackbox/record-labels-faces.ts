/**
 * How a test reads the words of a record page: the pages of one record, and
 * the lines that say what each of them shows.
 */

import type { Api } from "#test/blackbox/api.ts";
import type { App } from "#test/blackbox/driver.ts";
import { decodeEntities } from "#test-utils/test-browser/parsing.ts";

export interface Shop {
  api: Api;
  app: App;
}

/** The addresses of one record's pages. A record has no create page or no
 * Actions tab when its row has no such address. */
export interface Pages {
  actions?: string;
  delete: string;
  list?: string;
  new?: string;
}

const textOf = (fragment: string): string =>
  decodeEntities(
    fragment
      .replaceAll(/<[^>]+>/g, " ")
      .replaceAll(/\s+/g, " ")
      .trim(),
  );

/** The page without its navigation bars and the templates after its body. */
const bodyOf = (html: string): string =>
  html.slice(html.lastIndexOf("</nav>"), html.indexOf("<template"));

/** The text of every element with this tag. */
const textsOf = (html: string, tag: string): string[] =>
  [
    ...bodyOf(html).matchAll(
      new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"),
    ),
  ]
    .map((match) => textOf(match[1]!))
    .filter((text) => text !== "");

const titleOf = (html: string): string =>
  textOf(html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "no title");

/** The title, the headings, and the buttons of a create page. */
const newFace = (html: string): string =>
  [
    titleOf(html),
    textsOf(html, "h1").join(" / "),
    textsOf(html, "button").join(" / "),
  ].join(" | ");

/** The title, the headings, the name box, and the buttons of a delete page. */
const deleteFace = (html: string): string =>
  [
    titleOf(html),
    textsOf(html, "h1").join(" / "),
    textOf(
      html.match(/<label>([^<]*)<input[^>]*name="confirmIdentifier"/)?.[1] ??
        "no name box",
    ),
    textsOf(html, "button").join(" / "),
  ].join(" | ");

/** The text of each link to a delete page on an Actions tab. */
const actionsFace = (html: string): string =>
  [
    ...bodyOf(html).matchAll(
      /<a [^>]*href="[^"]*\/delete"[^>]*>([\s\S]*?)<\/a>/g,
    ),
  ]
    .map((match) => textOf(match[1]!))
    .join(" / ");

/** The error that the page shows above its navigation bars. */
const refusalFace = (html: string): string =>
  textOf(html.match(/class="error"[^>]*>([^<]*)</)?.[1] ?? "no refusal");

/** One page of a record, or its status when the page is not served. */
const faceOf =
  (app: App, face: (html: string) => string) =>
  async (path: string | undefined): Promise<string> => {
    if (path === undefined) return "no page";
    const page = await app.get(path);
    return page.status === 200 ? face(page.html) : `status ${page.status}`;
  };

/** Send a wrong name to the delete page, and read what the page answers. */
const refusalOf = async (app: App, path: string): Promise<string> => {
  const sent = await app.submit(path, { confirmIdentifier: "Not the name" });
  if (sent.location === null) return `status ${sent.status}`;
  return refusalFace((await app.get(sent.location)).html);
};

/** The title, the headings, and the Add link of a list page. */
const listFace = (html: string): string =>
  [
    titleOf(html),
    textsOf(html, "h1").join(" / "),
    [
      ...bodyOf(html).matchAll(
        /<a [^>]*href="[^"]*\/new"[^>]*>([\s\S]*?)<\/a>/g,
      ),
    ]
      .map((match) => textOf(match[1]!))
      .join(" / "),
  ].join(" | ");

/** What one record's pages say, one line each. */
export const labelsOf = async (app: App, pages: Pages): Promise<string[]> => [
  `list: ${await faceOf(app, listFace)(pages.list)}`,
  `new: ${await faceOf(app, newFace)(pages.new)}`,
  `actions: ${await faceOf(app, actionsFace)(pages.actions)}`,
  `delete: ${await faceOf(app, deleteFace)(pages.delete)}`,
  `refusal: ${await refusalOf(app, pages.delete)}`,
];
