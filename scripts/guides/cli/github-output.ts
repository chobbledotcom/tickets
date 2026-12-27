/** The workflow reads one JSON object naming the video for each guide. An
 * empty object means no guide links render, which is what a build without CDN
 * secrets must do: the MP4s could not be served from the edge script. */

import type { GuideVideoAssets } from "#features/guide/video.ts";
import { appendGithubOutput } from "#scripts/github-actions.ts";

export const writeGuideVideosOutput = (videos: GuideVideoAssets): void => {
  appendGithubOutput("guide_videos", JSON.stringify(videos));
};

/** A run without a CDN base cannot name a video. It reports an empty map, so
 * every guide link stays hidden. */
export const hideGuideVideos = (reason: string): void => {
  console.log(
    `${reason}: skipping the guide videos. The app hides their links.`,
  );
  writeGuideVideosOutput({});
};
