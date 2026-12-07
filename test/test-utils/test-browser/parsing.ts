/**
 * Reading plain facts back off a served page: its words with the markup taken
 * out, and the links it offers. Nothing here touches a browser or a request —
 * markup goes in, answers come out.
 */

import { requiredMapValue } from "#fp";

export const stripTags = (html: string): string =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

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

/** Collect all capture-group matches for a regex against a string */
export const regexCollect = <T>(
  re: RegExp,
  html: string,
  transform: (m: RegExpExecArray) => T,
): T[] => {
  const results: T[] = [];
  let m = re.exec(html);
  while (m !== null) {
    results.push(transform(m));
    m = re.exec(html);
  }
  return results;
};

/** Match info for a found link */
export type LinkMatch = { href: string; text: string };

/** Find all links in HTML */
export const findAllLinks = (html: string): LinkMatch[] =>
  regexCollect(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, html, (m) => ({
    href: decodeEntities(m[1]!),
    text: decodeEntities(stripTags(m[2]!)),
  }));

/** The links the page's navigation bars offer, read out of the bars alone — a
 * link in the page's own words is not a menu link. */
export const findAllNavLinks = (html: string): LinkMatch[] =>
  regexCollect(/<nav\b[^>]*>([\s\S]*?)<\/nav>/gi, html, (m) => m[1]!).flatMap(
    (nav) => findAllLinks(nav),
  );

/** Find a link whose visible text contains the search string (case-insensitive) */
export const findLinkByText = (
  html: string,
  text: string,
): LinkMatch | null => {
  const lower = text.toLowerCase();
  return (
    findAllLinks(html).find((l) => l.text.toLowerCase().includes(lower)) ?? null
  );
};
