/**
 * Find the newest published video for each guide without recording one. A
 * deploy reads the small current pointer that a publish run writes beside its
 * video. The pointer matches only the storyboard and pipeline in this
 * checkout, so an edited storyboard hides the video until the next publish
 * run replaces the pointer.
 *
 * Every input comes from the caller, so the module holds no browser, no
 * evidence file, and no process state: the resolve command supplies the CDN
 * location and the tests supply a fake.
 */

import type { GuideVideoAssets } from "#features/guide/video.ts";
import { compact } from "#fp";
import { type CdnPublicLocation, publicUrlFor } from "#scripts/static-cdn.ts";
import { readCdnPointer } from "./cdn-pointer.ts";
import { parseGuideStoryboard } from "./storyboard.ts";
import { GUIDE_SLUGS, guideStoryboard } from "./storyboards/index.ts";
import {
  type GuideCurrentPointer,
  guideCurrentPointerPath,
  guideStoryboardHash,
  parseGuideCurrentPointer,
} from "./video.ts";

const MP4_MEDIA_TYPE = "video/mp4";

export interface ResolveGuideVideosOptions {
  fetcher: typeof fetch;
  location: CdnPublicLocation;
  slug?: string | undefined;
}

export interface ResolvedGuideVideos {
  /** Guides with no current video for this checkout. */
  missing: readonly string[];
  videos: GuideVideoAssets;
}

const readCurrentPointer = (
  location: CdnPublicLocation,
  fetcher: typeof fetch,
  slug: string,
): Promise<GuideCurrentPointer | null> =>
  readCdnPointer(
    fetcher,
    publicUrlFor(location, guideCurrentPointerPath(slug)),
    parseGuideCurrentPointer,
    `${slug} (current guide)`,
  );

const servesVideo = async (
  location: CdnPublicLocation,
  fetcher: typeof fetch,
  video: string,
): Promise<boolean> => {
  const head = await fetcher(publicUrlFor(location, video), {
    method: "HEAD",
  });
  await head.body?.cancel();
  const contentType = (head.headers.get("content-type") ?? "").toLowerCase();
  return head.ok && contentType.startsWith(MP4_MEDIA_TYPE);
};

/** The current video for these storyboard inputs, when the CDN has one. An
 * unreadable pointer, a storyboard from another revision, and a missing or
 * wrongly typed video are all a miss. */
export const currentVideoFor = async (
  location: CdnPublicLocation,
  fetcher: typeof fetch,
  inputs: { slug: string; storyboard: string },
): Promise<string | null> => {
  const pointer = await readCurrentPointer(location, fetcher, inputs.slug);
  if (pointer === null) return null;
  if (pointer.storyboard !== (await guideStoryboardHash(inputs))) return null;
  return (await servesVideo(location, fetcher, pointer.video))
    ? pointer.video
    : null;
};

/** The public video for each guide that already has current footage. A guide
 * whose storyboard or pipeline changed is reported as missing, so no page
 * links to footage that no longer matches the story. */
export const resolveGuideVideos = async ({
  fetcher,
  location,
  slug,
}: ResolveGuideVideosOptions): Promise<ResolvedGuideVideos> => {
  const slugs = slug === undefined ? GUIDE_SLUGS : [slug];
  const entries = await Promise.all(
    slugs.map(async (guideSlug) => {
      const storyboard = JSON.stringify(
        parseGuideStoryboard(guideStoryboard(guideSlug)),
      );
      const video = await currentVideoFor(location, fetcher, {
        slug: guideSlug,
        storyboard,
      });
      return { slug: guideSlug, video };
    }),
  );
  const videos: GuideVideoAssets = Object.fromEntries(
    compact(
      entries.map(({ slug: guideSlug, video }) =>
        video === null
          ? null
          : ([guideSlug, { video: publicUrlFor(location, video) }] as const),
      ),
    ),
  );
  const missing = entries
    .filter(({ video }) => video === null)
    .map(({ slug: guideSlug }) => guideSlug);
  return { missing, videos };
};
