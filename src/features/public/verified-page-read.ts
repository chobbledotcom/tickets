import { getDb } from "#db/client.ts";
import type { ImageUrls } from "#db/image-urls.ts";
import type { StatementClient } from "#db/statement-client.ts";
import { sumOf, ttlCache } from "#fp";
import { registerCacheReset } from "#shared/cache-registry.ts";
import { nowMs } from "#shared/now.ts";
import {
  publicPageNow,
  reachedPublicPageCutoff,
} from "#shared/public-page-deadline.ts";
import {
  openingRevisionOrNull,
  writeRequestField,
} from "#shared/request-context.ts";
import type { Review } from "#shared/reviews/types.ts";
import type { NavLevel } from "#shared/site-pages/types.ts";
import { navFlags, type PublicNavProps } from "#templates/public/shared.tsx";
import type { Image, NewsPostCard } from "#types";

type PageData = {
  images: ImageUrls;
  nav: PublicNavProps;
  cards?: readonly (NewsPostCard | Review)[];
  galleryImages?: readonly Image[];
  reviews?: readonly Review[];
};

const submenuLinks = sumOf((level: NavLevel) => level.nodes.length);

/** Limit the rows per entry as well as the number of entries. The last
 * submenu already includes the current page's children. */
const fitsCache = (data: PageData) => {
  const { listingsNav, pages } = data.nav;
  const rows =
    data.images.size +
    pages.rootPageNodes.length +
    submenuLinks(pages.submenuLevels) +
    ("nodes" in listingsNav ? listingsNav.nodes.length : 0) +
    (data.cards?.length ?? 0) +
    (data.galleryImages?.length ?? 0) +
    (data.reviews?.length ?? 0);
  return rows <= 128;
};

type Verified<Value> = {
  client: StatementClient;
  deadline: number;
  revision: string;
  value: NonNullable<Value>;
};

/** A link can expire without a write. A hit must pass the same deadline
 * to the next response and its validator. */
export const verifiedPageRead = <Key, Value extends PageData | null>(
  capacity: number,
  read: (key: Key) => Promise<Value>,
) => {
  const cache = ttlCache<Key, Verified<Value>>(
    Number.POSITIVE_INFINITY,
    nowMs,
    capacity,
  );
  registerCacheReset(cache.invalidate);
  return async (key: Key): Promise<Value> => {
    const revision = openingRevisionOrNull();
    if (revision === null) return read(key);
    const client = getDb();
    const cached = cache.get(key);
    if (
      cached?.client === client &&
      cached.revision === revision &&
      !reachedPublicPageCutoff(publicPageNow(), cached.deadline)
    ) {
      writeRequestField("pageImageUrls", cached.value.images);
      return { ...cached.value, nav: { ...cached.value.nav, ...navFlags() } };
    }

    const value = await read(key);
    if (value !== null && fitsCache(value)) {
      writeRequestField("saveVerifiedPageRead", (deadline) =>
        cache.put(key, { client, deadline, revision, value }),
      );
    }
    return value;
  };
};
