#!/usr/bin/env -S deno run --allow-all
import { resolveGuideVideos } from "#scripts/guides/resolve-videos.ts";
import { loadCdnUrl } from "#scripts/static-cdn.ts";
import { hideGuideVideos, writeGuideVideosOutput } from "./github-output.ts";

const cdnUrl = loadCdnUrl(Deno.env.toObject());
if (cdnUrl === null) {
  await hideGuideVideos("No CDN_URL");
} else {
  const resolved = await resolveGuideVideos({
    fetcher: fetch,
    location: { cdnUrl },
  });
  if (resolved.missing.length > 0) {
    console.warn(
      `No current guide video for ${resolved.missing.join(", ")}. Run "deno task guide:publish" to refresh it.`,
    );
  }
  console.log(
    `Using the current guide video(s):\n${JSON.stringify(resolved.videos, null, 2)}`,
  );
  await writeGuideVideosOutput(resolved.videos);
}
