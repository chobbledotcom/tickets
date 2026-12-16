/**
 * Chrome's own screencast is the footage. It sends one JPEG whenever the page
 * paints, so a character typed into a field and a smooth scroll both arrive as
 * the user would see them. The first frame fixes time zero for the timeline.
 */

import { join } from "@std/path";
import {
  failAfterCleanups,
  runCleanups,
  withCleanup,
} from "#scripts/cleanup.ts";
import { recordCell } from "#scripts/fp.ts";
import { frameFileName } from "#scripts/guides/frame-name.ts";
import { frameTimeMs } from "#scripts/guides/record/frame-time.ts";
import { GUIDE_DEVICE_SCALE_FACTOR } from "#scripts/guides/video.ts";
import type { CDPSession } from "#scripts/playwright.ts";
import { raceWithDelay } from "#scripts/process.ts";

const FIRST_FRAME_TIMEOUT_MS = 10_000;

export interface ScreencastHost<Target> {
  context(): {
    newCDPSession(page: Target): Promise<CDPSession>;
  };
}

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

type FirstFrameOutcome =
  | { ok: true; startMs: number }
  | { error: unknown; ok: false }
  | { ok: false; timeout: true };

export const startScreencast = async <Target extends ScreencastHost<Target>>(
  page: Target,
  outputDir: string,
  viewport: { height: number; width: number },
): Promise<Screencast> => {
  await Deno.mkdir(outputDir, { recursive: true });
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const frames: RecordedScreencastFrame[] = [];
  const state = recordCell<{
    startWallClockMs: number | undefined;
    writeError: { error: unknown } | undefined;
    writes: Promise<void>;
  }>({
    startWallClockMs: undefined,
    writeError: undefined,
    writes: Promise.resolve(),
  });
  const firstFrame = Promise.withResolvers<number>();
  // Claim the outcome now so an early frame failure never causes an unhandled rejection.
  const firstOutcome: Promise<FirstFrameOutcome> = firstFrame.promise.then(
    (startMs) => ({ ok: true, startMs }),
    (error: unknown) => ({ error, ok: false }),
  );

  cdp.on("Page.screencastFrame", (event) => {
    state.patch({
      writes: state.get().writes.then(async () => {
        if (state.get().writeError !== undefined) return;
        try {
          const wallMs =
            event.metadata.timestamp === undefined
              ? Date.now()
              : event.metadata.timestamp * 1000;
          const startMs = state.get().startWallClockMs ?? wallMs;
          state.patch({ startWallClockMs: startMs });
          const file = frameFileName(frames.length + 1, "jpg");
          await Deno.writeFile(
            join(outputDir, file),
            decodableFrame(event.data),
          );
          // single-assignment-ignore: appends each CDP screencast frame to shared stream list
          frames.push({
            atMs: frameTimeMs(wallMs, startMs, frames.at(-1)?.atMs ?? 0),
            file,
          });
          await cdp.send("Page.screencastFrameAck", {
            sessionId: event.sessionId,
          });
          firstFrame.resolve(startMs);
        } catch (error) {
          state.patch({ writeError: { error } });
          firstFrame.reject(error);
        }
      }),
    });
  });

  try {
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
  } catch (error) {
    return await failAfterCleanups(error, [() => cdp.detach()]);
  }

  const stopStream = async (): Promise<void> => {
    await cdp.send("Page.stopScreencast");
  };

  const first = await raceWithDelay<FirstFrameOutcome>(
    firstOutcome,
    FIRST_FRAME_TIMEOUT_MS,
    () => ({ ok: false, timeout: true }),
  );
  if (!first.ok) {
    const failure =
      "timeout" in first
        ? new Error("Chrome sent no screen frame within 10 seconds")
        : first.error;
    return await failAfterCleanups(failure, [stopStream, () => cdp.detach()]);
  }

  const drainWrites = async (): Promise<void> => {
    await state.get().writes;
    const failure = state.get().writeError;
    if (failure !== undefined) throw failure.error;
  };

  const stop = (): Promise<void> =>
    runCleanups([stopStream, drainWrites, () => cdp.detach()]);

  return {
    frames,
    now: () => Math.max(0, Math.round(Date.now() - first.startMs)),
    stop,
  };
};

/** Run a recording and always stop Chrome's stream, even when an action throws. */
export const withScreencast = async <T, Target extends ScreencastHost<Target>>(
  target: {
    outputDir: string;
    page: Target;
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
