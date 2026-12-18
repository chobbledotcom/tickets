// effects: pure
/// <reference lib="dom" />
/**
 * Lazy, cached admin option loaders (images and booking targets).
 * Fetches on first use, validates with Valibot, and drops failed loads so a
 * later open can retry.
 */

import * as v from "valibot";
import { stateCell } from "#shared/fp-cells.ts";
import {
  IMAGE_LIBRARY_CHANGED,
  type ImageOption,
  ImageOptionsReplySchema,
} from "#shared/images/picker.ts";

/** One lazily loaded, cached admin option list. */
export interface OptionLibrary<T> {
  load: () => Promise<T[]>;
}

/** The site's image library as one picker reads it. */
export type ImageLibrary = OptionLibrary<ImageOption>;

/** Build a lazy, cached JSON option loader. An optional page event invalidates
 *  the cached list whenever the underlying records change. */
export const createOptionLibrary = <T>(config: {
  invalidationEvent?: string;
  label: string;
  parse: (data: unknown) => T[];
  url: string;
}): OptionLibrary<T> => {
  const cached = stateCell<Promise<T[]> | null>(null);
  if (config.invalidationEvent !== undefined) {
    document.addEventListener(config.invalidationEvent, () => {
      cached.write(null);
    });
  }
  const fetchOptions = async (): Promise<T[]> => {
    const response = await fetch(config.url);
    if (!response.ok) {
      throw new Error(`${config.label} responded ${response.status}`);
    }
    return config.parse(await response.json());
  };
  return {
    load: () => {
      const existing = cached.get();
      if (existing !== null) return existing;
      const pending = fetchOptions().catch((error) => {
        // A failed load must not poison later opens, and a stale failure must
        // not clear a newer load that started after a change event.
        if (cached.get() === pending) cached.write(null);
        throw error;
      });
      cached.write(pending);
      return pending;
    },
  };
};

export const createImageLibrary = (): ImageLibrary =>
  createOptionLibrary({
    invalidationEvent: IMAGE_LIBRARY_CHANGED,
    label: "image options",
    parse: (data) => v.parse(ImageOptionsReplySchema, data).images,
    url: "/admin/images/options",
  });
