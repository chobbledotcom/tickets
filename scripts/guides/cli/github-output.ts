/** The workflow reads one JSON object naming the video for each guide. An
 * empty object means no guide links render, which is what a build without CDN
 * secrets must do: the MP4s could not be served from the edge script. */

import type { GuideVideoAssets } from "#shared/guide-video.ts";

export const writeGuideVideosOutput = async (
  videos: GuideVideoAssets,
): Promise<void> => {
  const githubOutput = Deno.env.get("GITHUB_OUTPUT");
  if (githubOutput === undefined) return;
  await Deno.writeTextFile(
    githubOutput,
    `guide_videos=${JSON.stringify(videos)}\n`,
    { append: true },
  );
};

/** A run without a CDN base cannot name a video. It reports an empty map, so
 * every guide link stays hidden. */
export const hideGuideVideos = async (reason: string): Promise<void> => {
  console.log(
    `${reason}: skipping the guide videos. The app hides their links.`,
  );
  await writeGuideVideosOutput({});
};
