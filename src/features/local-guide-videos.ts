// effects: pure
/**
 * The local guide video route. A development run reports each recorded MP4 at
 * `/guide-videos/<slug>`, and this route reads it from `reports/guides/`. A
 * build that published its videos names absolute CDN URLs, so it answers 404
 * here and never reads a file.
 */

import { join } from "@std/path";
import type { TypedRouteHandler } from "#features/router.ts";
import { guideVideoFor } from "#shared/guide-video.ts";
import { currentGuideVideos } from "#shared/guide-videos.ts";
import { readFileOrNull } from "#shared/read-file.ts";

/** Where the recorder writes one guide's MP4, relative to the working tree. */
const GUIDE_VIDEO_DIR = "reports/guides";

/** The site path that the development map names for one local video. */
const localGuideVideoPath = (slug: string): string => `/guide-videos/${slug}`;

export const handleLocalGuideVideo: TypedRouteHandler<
  "GET /guide-videos/:slug"
> = async (_request, { slug }) => {
  const video = guideVideoFor(currentGuideVideos(), slug);
  if (video?.video !== localGuideVideoPath(slug)) {
    return new Response(null, { status: 404 });
  }
  const bytes = await readFileOrNull(join(GUIDE_VIDEO_DIR, slug, "guide.mp4"));
  return bytes === null
    ? new Response(null, { status: 404 })
    : new Response(bytes.buffer as BodyInit, {
        headers: { "content-type": "video/mp4" },
      });
};
