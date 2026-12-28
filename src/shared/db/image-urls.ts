/**
 * The id-to-URL lookup the markdown render resolves img#N references with.
 */

import { cachedPart, type FillableRead, fillRows } from "#db/fill-together.ts";
import { createPrimaryCacheRefill } from "#db/primary-reads.ts";
import { publicPageCache, publicPageRef } from "#db/public-page-reads.ts";
import { readRows } from "#db/read.ts";
import { among } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  currentVersion,
  getCurrentSettingsVersion,
} from "#db/settings/cache.ts";
import { mapById } from "#fp";
import { registerTableInvalidation } from "#shared/cache-registry.ts";
import { partitionCached } from "#shared/fp-records.ts";
import { getImageProxyUrl } from "#shared/image-proxy-url.ts";
import {
  currentRequestStore,
  getPageImageUrls,
  storeSlot,
  updateRequestSlot,
} from "#shared/request-context.ts";

/** The id→uid-URL table the markdown render resolves the editor's `img#N`
 * references against. Each entry maps one referenced image's id to its
 * canonical filename URL, so no image is ever addressable by id. */
export type ImageUrls = ReadonlyMap<number, string>;

/** The markdown texts an image-url lookup scans. */
type ImageUrlTexts = readonly (string | null | undefined)[];

/** The image ids the texts name, deduplicated. A text that names no image
 * contributes nothing. */
const referencedImageIds = (texts: ImageUrlTexts): number[] => [
  ...new Set(
    texts
      .filter((text): text is string => typeof text === "string")
      .flatMap((text) =>
        [...text.matchAll(/img#(\d+)/g)]
          .map((match) => Number(match[1]))
          .filter((id) => Number.isSafeInteger(id) && id > 0),
      ),
  ),
];

/** The per-isolate id→URL cache. The whole map is valid for one settings
 * version. Every images write bumps that version in its transaction, so a
 * write makes the next lookup drop the map. The migration runner bumps it
 * when it records a batch. Any other write to the images rows — an operator's
 * out-of-band SQL — must bump the same SETTINGS_VERSION row. Otherwise the
 * map stays until some spine write lands. Apps live about 30 seconds, so a
 * warm entry dies before staleness matters. The version check is the only
 * staleness signal the cache needs. */
const cacheBound = 200;

const [getCache, setCache, clearCache] = publicPageRef<{
  urls: Map<number, string>;
  version: number;
} | null>(() => null);

const imageUrlsRefill = createPrimaryCacheRefill();

registerTableInvalidation(["images"], (cause) => {
  imageUrlsRefill.afterInvalidation(cause === "write");
  clearCache();
});

const imageCacheVersion = () =>
  publicPageCache() ? currentVersion() : getCurrentSettingsVersion();

const imageFiles = (ids: number[]) =>
  from(tables.images)
    .where({ deletePending: 0 })
    .where((image) => among(image.id, ids))
    .pick("id", "filename");

const imageUrlMap = mapById((row: { id: number; filename: string }) =>
  getImageProxyUrl(row.filename),
);

/** The read is bounded by the ids the texts actually reference. Answers come
 * from the cache while its version matches. The misses share one batched
 * query, and a failed lookup fills nothing. A fill that carries the map
 * past the bound resets it, so the map never grows without limit. It runs
 * only when the texts name any image. */
export const imageUrlsFor = async (
  texts: ImageUrlTexts,
): Promise<ImageUrls> => {
  const ids = referencedImageIds(texts);
  if (ids.length === 0) return new Map();
  const version = await imageCacheVersion();
  const cache = getCache();
  const cached = cache?.version === version ? cache.urls : undefined;
  const { hits: cachedEntries, missing } = partitionCached(ids, (id) =>
    cached?.get(id),
  );
  if (missing.length === 0) return cachedEntries;
  const fetched = imageUrlMap(
    await imageUrlsRefill.fetch(() => readRows(imageFiles(missing))),
  );
  const warm = new Map<number, string>([...(cached ?? []), ...fetched]);
  setCache({ urls: warm.size > cacheBound ? new Map() : warm, version });
  return new Map([...cachedEntries, ...fetched]);
};

const pageImageUrlsSlot = storeSlot(
  "pageImageUrls",
  (): Map<number, string> => new Map(),
);

/** Merge one id→URL table into the request's page-image slot, which
 * renderMarkdown's default reads. No-op outside a request, so out-of-request
 * work cannot seed a table into any later one. */
export const mergePageImageUrls = (table: ImageUrls): void => {
  updateRequestSlot(pageImageUrlsSlot, (urls) => new Map([...urls, ...table]));
};

/** Run the bounded lookup for the texts' img#N references and merge the
 * result into the request's page-image slot. No request context → no-op.
 * Texts that name no image query nothing and merge nothing. */
export const addPageImageUrls = async (texts: ImageUrlTexts): Promise<void> => {
  if (!currentRequestStore()) return;
  mergePageImageUrls(await imageUrlsFor(texts));
};

/** A fresh public render can load the image files with the menu. */
const pageImageReads = (texts: ImageUrlTexts): FillableRead[] => {
  const ids = referencedImageIds(texts);
  if (ids.length === 0) return [];
  return [
    fillRows(imageFiles(ids), (rows) => mergePageImageUrls(imageUrlMap(rows))),
  ];
};

/** Only a fresh public render can bypass the versioned picture cache. */
export const pageImageUrls = (texts: ImageUrlTexts) => {
  const fresh = publicPageCache() !== undefined;
  return cachedPart(
    fresh ? pageImageReads(texts) : [],
    getPageImageUrls,
    fresh ? undefined : addPageImageUrls(texts),
  );
};

/** Write the notes' img#N table into the request's page-image slot. The
 * attendees list, the listing panels, and the attendee banner all render
 * system notes. */
export const addNoteImageUrls = async (
  notes: readonly { note: string }[],
): Promise<void> => addPageImageUrls(notes.map((note) => note.note));

/** The pieces of a rendered ticket page whose markdown can name an image. */
export type TicketPageTexts = {
  listings: readonly { listing: { description: string | null } }[];
  questions: readonly { text: string }[];
  groupDescription?: string;
  terms?: string | null;
  footer?: string | null;
  packages: readonly { description: string }[];
};

const ticketPageTexts = (page: TicketPageTexts): ImageUrlTexts => [
  ...page.listings.map((entry) => entry.listing.description),
  ...page.questions.map((question) => question.text),
  page.groupDescription,
  page.terms,
  page.footer,
  ...page.packages.map((pkg) => pkg.description),
];

/** Load one ticket page's img#N table inside a shared page batch. */
export const ticketPageImageUrlsPart = (page: TicketPageTexts) =>
  pageImageUrls(ticketPageTexts(page));

/** Write one ticket page's img#N table into the request's page-image slot.
 * The lookup is one bounded batch over the listing descriptions, the question
 * texts, the group description, the terms, the site footer, and the packages'
 * descriptions. The submit, quote, and API flows never call it. */
export const addTicketPageImageUrls = async (
  page: TicketPageTexts,
): Promise<void> => addPageImageUrls(ticketPageTexts(page));
