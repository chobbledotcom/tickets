// effects: pure
/**
 * Absolute URL helpers for resolving short-form `img#N` references in
 * plain-text outputs read away from the site (bulk emails and syndication feeds).
 */

import { shortFormImageId } from "#shared/images/short-form.ts";
import { rewriteImageDestinations } from "#shared/markdown.ts";

/** Prefix every root-relative image path with the site origin. External
 * readers (email clients, RSS readers, calendar apps) cannot resolve
 * root-relative `/image/...` paths. */
export const absoluteImageUrls = (
  imageUrls: ReadonlyMap<number, string>,
  domain: string,
): Map<number, string> =>
  new Map([...imageUrls].map(([id, url]) => [id, `https://${domain}${url}`]));

/** Replace a plain-text body's short-form image references (`![alt](img#N)`)
 * with URLs from the table, the text counterpart of `renderMarkdown`'s image
 * resolution. Reference-style pictures (`![alt][name]` with `[name]: img#N`)
 * resolve alongside their definitions. Code spans, fenced code blocks,
 * external URLs, prose naming `img#N`, and missing IDs keep their written form. */
export const resolveImageReferences = (
  text: string,
  imageUrls: ReadonlyMap<number, string>,
): string =>
  rewriteImageDestinations(text, (href) => {
    const id = shortFormImageId(href);
    return id === undefined ? undefined : imageUrls.get(id);
  });
