/**
 * How a test reads the words of a record page: the pages of one record, and
 * the lines that say what each of them shows.
 */

import type { Api } from "#test/blackbox/api.ts";
import type { App, Page } from "#test/blackbox/driver.ts";
import { type PageScope, pageRoot } from "#test-utils/test-browser/page.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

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

/** Record labels follow the last navigation bar and precede the editor templates. */
export const labelsOfKind = (page: PageScope, selector: string): string => {
  const ordered = Array.from(
    pageRoot(page).querySelectorAll(`nav,template,${selector}`),
  );
  const lastBar = ordered.findLastIndex(
    (element) => element.localName === "nav",
  );
  const firstTemplate = ordered.findIndex(
    (element) => element.localName === "template",
  );
  return ordered
    .slice(lastBar + 1, firstTemplate < 0 ? undefined : firstTemplate)
    .filter((element) => !element.closest("nav"))
    .map(pageText)
    .filter((text) => text !== "")
    .join(" / ");
};

const titleOf = (page: Page): string =>
  pageText(pageRegion(page, "title", "title"));

/** The title, the headings, and the buttons of a create page. */
const newFace = (page: Page): string =>
  [titleOf(page), labelsOfKind(page, "h1"), labelsOfKind(page, "button")].join(
    " | ",
  );

/** The title, the headings, the name box, and the buttons of a delete page. */
const deleteFace = (page: Page): string =>
  [
    titleOf(page),
    labelsOfKind(page, "h1"),
    pageText(
      pageRegion(
        page,
        'label input[name="confirmIdentifier"]',
        "confirmation box",
      ).closest("label")!,
    ),
    labelsOfKind(page, "button"),
  ].join(" | ");

/** The text of each link to a delete page on an Actions tab. */
const actionsFace = (page: Page): string =>
  labelsOfKind(page, 'a[href$="/delete"]');

/** One page of a record, or its status when the page is not served. */
const faceOf =
  (app: App, face: (page: Page) => string) =>
  async (path: string | undefined): Promise<string> => {
    if (path === undefined) return "no page";
    const page = await app.get(path);
    return page.status === 200 ? face(page) : `status ${page.status}`;
  };

/** Send a wrong name to the delete page, and read what the page answers. */
const refusalOf = async (app: App, path: string): Promise<string> => {
  const sent = await app.submit(path, { confirmIdentifier: "Not the name" });
  return pageText(
    pageRegion(await app.get(sent.location!), "div.error", "error"),
  );
};

/** The title, the headings, and the Add link of a list page. */
const listFace = (page: Page): string =>
  [
    titleOf(page),
    labelsOfKind(page, "h1"),
    labelsOfKind(page, 'a[href$="/new"]'),
  ].join(" | ");

/** What one record's pages say, one line each. */
export const labelsOf = async (app: App, pages: Pages): Promise<string[]> => [
  `list: ${await faceOf(app, listFace)(pages.list)}`,
  `new: ${await faceOf(app, newFace)(pages.new)}`,
  `actions: ${await faceOf(app, actionsFace)(pages.actions)}`,
  `delete: ${await faceOf(app, deleteFace)(pages.delete)}`,
  `refusal: ${await refusalOf(app, pages.delete)}`,
];
