/**
 * Chrome's own screencast is the footage. It sends one JPEG whenever the page
 * paints, so a character typed into a field and a smooth scroll both arrive as
 * the user would see them. The first frame fixes time zero for the timeline.
 */

import { join } from "@std/path";
import { withCleanup } from "#scripts/cleanup.ts";
import { recordCell } from "#scripts/fp.ts";
import { frameFileName } from "#scripts/guides/frame-name.ts";
import { frameTimeMs } from "#scripts/guides/record/frame-time.ts";
import { GUIDE_DEVICE_SCALE_FACTOR } from "#scripts/guides/video.ts";
import type { CDPSession, Page } from "#scripts/playwright.ts";

const FIRST_FRAME_TIMEOUT_MS = 10_000;

export interface RecordedScreencastFrame {
  atMs: number;
  file: string;
}

export interface Screencast {
  frames: readonly RecordedScreencastFrame[];
  now: () => number;
  stop: () => Promise<void>;
}

const decodableFrame = (data: string): Uint8Array => {
  const bytes = Uint8Array.fromBase64(data);
  if (bytes.length === 0) throw new Error("Chrome sent an empty screen frame");
  return bytes;
};

export const startScreencast = async (
  page: Page,
  outputDir: string,
  viewport: { height: number; width: number },
): Promise<Screencast> => {
  await Deno.mkdir(outputDir, { recursive: true });
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const frames: RecordedScreencastFrame[] = [];
  const state = recordCell<{
    startWallClockMs: number | undefined;
    writes: Promise<void>;
  }>({
    startWallClockMs: undefined,
    writes: Promise.resolve(),
  });
  const firstFrame = Promise.withResolvers<void>();

  cdp.on("Page.screencastFrame", (event) => {
    state.patch({
      writes: state.get().writes.then(async () => {
        const wallMs =
          event.metadata.timestamp === undefined
            ? Date.now()
            : event.metadata.timestamp * 1000;
        const startMs = state.get().startWallClockMs ?? wallMs;
        state.patch({ startWallClockMs: startMs });
        const file = frameFileName(frames.length + 1, "jpg");
        await Deno.writeFile(join(outputDir, file), decodableFrame(event.data));
        // single-assignment-ignore: appends each CDP screencast frame to shared stream list
        frames.push({
          atMs: frameTimeMs(wallMs, startMs, frames.at(-1)?.atMs ?? 0),
          file,
        });
        await cdp.send("Page.screencastFrameAck", {
          sessionId: event.sessionId,
        });
        firstFrame.resolve();
      }),
    });
  });

  await cdp.send("Page.startScreencast", {
    everyNthFrame: 1,
    format: "jpeg",
    // The guide browser runs at a forced 2x device scale, so the surface and
    // the frames are device pixels. The cap keeps that resolution instead of
    // letting Chrome fall back to the CSS-sized viewport.
    maxHeight: Math.round(viewport.height * GUIDE_DEVICE_SCALE_FACTOR),
    maxWidth: Math.round(viewport.width * GUIDE_DEVICE_SCALE_FACTOR),
    quality: 90,
  });

  const timeout = Promise.withResolvers<"timeout">();
  const timeoutId = setTimeout(
    () => timeout.resolve("timeout"),
    FIRST_FRAME_TIMEOUT_MS,
  );
  const first = await Promise.race([
    firstFrame.promise.then(() => "frame" as const),
    timeout.promise,
  ]);
  clearTimeout(timeoutId);
  if (first === "timeout") {
    await cdp.send("Page.stopScreencast").catch(() => {
      // The stream may already be gone after the first-frame timeout.
    });
    await cdp.detach().catch(() => {
      // The session may already be closed with the browser.
    });
    throw new Error("Chrome sent no screen frame within 10 seconds");
  }

  const stop = async (): Promise<void> => {
    await cdp.send("Page.stopScreencast");
    await state.get().writes;
    await cdp.detach();
  };

  return {
    frames,
    now: () => {
      const startMs = state.get().startWallClockMs;
      if (startMs === undefined) {
        throw new Error("The screencast has not started");
      }
      return Math.max(0, Math.round(Date.now() - startMs));
    },
    stop,
  };
};

/** Run a recording and always stop Chrome's stream, even when an action throws. */
export const withScreencast = async <T>(
  target: {
    outputDir: string;
    page: Page;
    viewport: { height: number; width: number };
  },
  run: (screencast: Screencast) => Promise<T>,
): Promise<T> => {
  const screencast = await startScreencast(
    target.page,
    target.outputDir,
    target.viewport,
  );
  return withCleanup(() => run(screencast), [screencast.stop]);
};
