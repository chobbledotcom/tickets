/** The words and links of a served page, or of one part of that page. */

import { requiredMapValue } from "#fp";
import { type PageScope, pageRoot } from "#test-utils/test-browser/page.ts";

/** The entities our templates emit, and the character a reader sees for each. */
/* jscpd:ignore-start -- static HTML entity lookup table */
const ENTITIES = new Map<string, string>([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
  ["&larr;", "\u2190"],
  ["&mdash;", "\u2014"],
  ["&nbsp;", " "],
  ["&times;", "\u00d7"],
]);
/* jscpd:ignore-end */

/** One pattern built from the table above, so the two cannot drift apart. */
const ANY_ENTITY = new RegExp([...ENTITIES.keys()].join("|"), "g");

/**
 * What a reader sees: one decoding pass, the way a browser does it, so nothing
 * the pass produces is decoded again. That keeps `&amp;times;` reading as the
 * literal "&times;" a browser shows, rather than as the "×" a single
 * `&times;` means — a page escaped twice must not read as if it were right.
 */
export const decodeEntities = (text: string): string =>
  text.replace(ANY_ENTITY, (entity) => requiredMapValue(ENTITIES, entity));

/** One region of a page, from its opening marker to where it closes. A page
 * that renders no such region is a loud failure. */
export const regionOutOf = (
  html: string,
  open: string,
  close: string,
  region: string,
): string => {
  const start = html.indexOf(open);
  if (start < 0) throw new Error(`the page renders no ${region}`);
  const end = html.indexOf(close, start);
  if (end < 0) throw new Error(`the page renders no ${region}`);
  return html.slice(start, end);
};

const collectWords = (
  node: Node,
  words: string[],
  skip?: (element: Element) => boolean,
): void => {
  if (node.nodeType === 3) {
    words.push(node.nodeValue!);
    return;
  }
  switch (node.nodeName) {
    case "SCRIPT":
    case "STYLE":
    case "TEMPLATE":
      return;
  }
  if (node.nodeType === 1 && skip?.(node as Element)) return;
  for (const child of node.childNodes) collectWords(child, words, skip);
};

const textPieces = (
  scope: PageScope,
  skip?: (element: Element) => boolean,
): string[] => {
  const words: string[] = [];
  collectWords(pageRoot(scope), words, skip);
  return words;
};

/** Do not read words inside regions that belong to another row or form. */
export const pageTextExcept = (
  scope: PageScope,
  skip?: (element: Element) => boolean,
): string => textPieces(scope, skip).join(" ").replace(/\s+/g, " ").trim();

/** Keep inline parts of a cell together, but leave out the records of a nested table. */
export const cellText = (cell: Element): string =>
  textPieces(cell, (element) => element.localName === "table")
    .join("")
    .replaceAll("\u00a0", " ");

/** Keep words on opposite sides of a tag separate. The parser already decoded them. */
export const pageText = (scope: PageScope): string => pageTextExcept(scope);

/** The region that a page must show for the test to proceed. */
export const pageRegion = (
  scope: PageScope,
  selector: string,
  region: string,
): Element => {
  const element = pageRoot(scope).querySelector(selector);
  if (!element) throw new Error(`the page renders no ${region}`);
  return element;
};

/** Match info for a found link */
export type LinkMatch = { href: string; text: string };

const linksMatching = (scope: PageScope, selector: string): LinkMatch[] =>
  Array.from(pageRoot(scope).querySelectorAll(selector), (anchor) => ({
    href: anchor.getAttribute("href")!,
    text: pageText(anchor),
  }));

export const findAllLinks = (scope: PageScope): LinkMatch[] =>
  linksMatching(scope, "a[href]");

/** The links the page's navigation bars offer, read out of the bars alone — a
 * link in the page's own words is not a menu link. */
export const findAllNavLinks = (scope: PageScope): LinkMatch[] =>
  linksMatching(scope, "nav a[href]");

/** Find a link whose visible text contains the search string (case-insensitive) */
export const findLinkByText = (
  scope: PageScope,
  text: string,
): LinkMatch | null => {
  const lower = text.toLowerCase();
  return (
    findAllLinks(scope).find((link) =>
      link.text.toLowerCase().includes(lower),
    ) ?? null
  );
};
