// effects: pure
/** The camera link plays the CDN guide video in the admin modal. The recordings
 * are silent, so the player autoplays muted. Without this script, the link still
 * opens the MP4 in a new tab. */

import { clickDelegate, createElement } from "#src/ui/client/dom.ts";
import { openAdminModal } from "./modal.ts";

const GUIDE_VIDEO_SELECTOR = "a[data-guide-video]";

const guideVideo = (src: string, title: string): HTMLVideoElement => {
  const video = createElement("video", {
    autoplay: true,
    className: "guide-video-player",
    controls: true,
    muted: true,
    playsInline: true,
    preload: "metadata",
    src,
    title,
  });
  video.setAttribute("referrerpolicy", "no-referrer");
  return video;
};

const openGuideVideo = (link: HTMLAnchorElement): void => {
  const title = link.dataset.guideTitle ?? link.title;
  openAdminModal(
    { collapsedTitle: title, key: `guide-video:${link.href}`, title },
    guideVideo(link.href, title),
  );
};

export const initGuideVideoLinks = clickDelegate<HTMLAnchorElement>(
  GUIDE_VIDEO_SELECTOR,
  openGuideVideo,
);
