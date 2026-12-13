// effects: pure
/// <reference lib="dom" />
/**
 * The shared admin image library cache: fetches `/admin/images/options` on
 * first use and caches the result until the page announces a change. Both the
 * listing images field and the markdown editor read through this module.
 */

import * as v from "valibot";
import { lazyRef } from "#fp";
import {
  IMAGE_LIBRARY_CHANGED,
  type ImageOption,
  ImageOptionsReplySchema,
} from "#shared/images/picker.ts";

/** The site's image library as one picker reads it: fetched on first use,
 * then cached. The page's library-changed event drops the cache, so the next
 * read fetches again. */
export interface ImageLibrary {
  load: () => Promise<ImageOption[]>;
}

const fetchImageOptions = async (): Promise<ImageOption[]> => {
  const response = await fetch("/admin/images/options");
  if (!response.ok) {
    throw new Error(`image options responded ${response.status}`);
  }
  return v.parse(ImageOptionsReplySchema, await response.json()).images;
};

export const createImageLibrary = (): ImageLibrary => {
  const [getPending, setPending] = lazyRef<Promise<ImageOption[]> | null>(
    () => null,
  );
  document.addEventListener(IMAGE_LIBRARY_CHANGED, () => {
    setPending(null);
  });
  return {
    load: () => {
      const existing = getPending();
      if (existing !== null) return existing;
      const pending = fetchImageOptions().catch((error) => {
        // A failed load must not poison later opens, and a stale failure must
        // not clear a newer load that started after a change event.
        if (getPending() === pending) setPending(null);
        throw error;
      });
      setPending(pending);
      return pending;
    },
  };
};
