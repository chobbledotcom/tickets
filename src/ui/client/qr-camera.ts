// effects: pure
/// <reference lib="dom" />
/**
 * Shared browser camera QR decode loop used by both the ticket check-in door
 * scanner (`/scanner.js`) and the warehouse scanner (`/stock-scanner.js`).
 */

import jsQRModule from "jsqr";
import * as v from "valibot";
import { recordCell } from "#shared/fp-cells.ts";
import { setDomProps } from "#src/ui/client/dom.ts";
import { createTimerSlot } from "#src/ui/client/lifecycle.ts";
import { FADE_DELAY_MS, type Say } from "#src/ui/client/scanner-messages.ts";

/** What the bundle reads from one decoded QR code. */
const DecodedSchema = v.nullable(v.object({ data: v.string() }));

/** The types of the package describe a default export, but its CommonJS
 *  build exports the decoder itself. The bundle checks what it got, one time. */
const decoder = v.parse(v.function(), jsQRModule);

/** The text of the QR code in one frame, or null when it holds none. */
export const decodeQrOrNull = (image: ImageData): string | null =>
  v.parse(DecodedSchema, decoder(image.data, image.width, image.height))
    ?.data ?? null;

export const QR_CAMERA_COOLDOWN_MS = 2000;
export const QR_CAMERA_INTERVAL_MS = 150;

/** Stop every active camera track on `video` and detach its stream. */
export const stopCameraStream = (video: HTMLVideoElement): void => {
  const tracks = (video.srcObject as MediaStream | null)?.getTracks() ?? [];
  for (const track of tracks) track.stop();
  video.srcObject = null;
};

const openCameraStream = async (video: HTMLVideoElement): Promise<boolean> => {
  try {
    video.srcObject = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
    });
  } catch {
    return false;
  }
  await video.play();
  return true;
};

/** Wire camera start and pagehide cleanup, calling onStarted on success. */
export const bindCameraStart = (
  video: HTMLVideoElement,
  startBtn: HTMLElement,
  options: {
    readonly deniedText: string;
    readonly onPageHide?: () => void;
    readonly onStarted: () => void;
    readonly say: Say;
    readonly scanningText: string;
  },
): void => {
  // Release the camera when the page leaves, bfcache included.
  document.addEventListener(
    "pagehide",
    options.onPageHide ?? (() => stopCameraStream(video)),
  );
  startBtn.addEventListener("click", async () => {
    if (!(await openCameraStream(video))) {
      options.say(options.deniedText, "error");
      return;
    }
    startBtn.classList.add("hidden");
    video.classList.remove("hidden");
    options.say(options.scanningText, "success");
    options.onStarted();
  });
};

/** Options for the shared camera QR decode loop. */
export type QrCameraOptions = {
  readonly cooldownMs?: number;
  readonly decode?: (image: ImageData) => string | null;
  readonly extract?: (raw: string) => string | null;
  readonly forgetDelayMs?: number;
  readonly intervalMs?: number;
  readonly onCode: (code: string) => Promise<unknown> | undefined;
  readonly onError?: (error: unknown) => void;
  readonly onInvalid?: () => void;
};

/** Controls returned by `startQrCamera`. */
export type QrCameraLoop = {
  /** Allow an immediately repeated scan of the last decoded code. */
  readonly resetLastCode: () => void;
  /** Stop polling frames and cancel pending timers. */
  readonly stop: () => void;
};

/** Run a polling QR camera loop over `video`: decode a frame, suppress
 *  immediate rescans of the same code within `forgetDelayMs`, serialize
 *  async `onCode` handling, and pause until `cooldownMs` elapses. */
export const startQrCamera = (
  video: HTMLVideoElement,
  options: QrCameraOptions,
): QrCameraLoop => {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (ctx === null) throw new Error("The canvas gives no 2d context");

  const cooldownMs = options.cooldownMs ?? QR_CAMERA_COOLDOWN_MS;
  const intervalMs = options.intervalMs ?? QR_CAMERA_INTERVAL_MS;
  const forgetDelayMs = options.forgetDelayMs ?? FADE_DELAY_MS;
  const nextTimer = createTimerSlot();
  const forgetTimer = createTimerSlot();
  const state = recordCell({
    lastCode: "",
    lastScanTime: 0,
    processing: false,
    stopped: false,
  });

  const again = (): void => {
    if (state.get().stopped) return;
    nextTimer.schedule(scan, intervalMs);
  };

  const decode = options.decode ?? decodeQrOrNull;

  const frameCodeOrNull = (): string | null => {
    setDomProps(canvas, { height: video.videoHeight, width: video.videoWidth });
    ctx.drawImage(video, 0, 0);
    return decode(ctx.getImageData(0, 0, canvas.width, canvas.height));
  };

  const settle = async (code: string): Promise<void> => {
    try {
      await options.onCode(code);
    } catch (error: unknown) {
      options.onError?.(error);
    } finally {
      state.patch({ processing: false });
      again();
    }
  };

  const nextRawCode = (): string | null => {
    const { lastScanTime, processing } = state.get();
    const cooling = Date.now() - lastScanTime < cooldownMs;
    const waiting = video.readyState < video.HAVE_ENOUGH_DATA;
    return waiting || processing || cooling ? null : frameCodeOrNull();
  };

  const acceptCode = (code: string): void => {
    state.patch({
      lastCode: code,
      lastScanTime: Date.now(),
      processing: true,
    });
    forgetTimer.schedule(() => {
      state.patch({ lastCode: "" });
    }, forgetDelayMs);
    void settle(code);
  };

  const scan = (): void => {
    const raw = nextRawCode();
    if (raw === null) return void again();
    const code = options.extract ? options.extract(raw) : raw;
    if (code === null) {
      state.patch({ lastScanTime: Date.now() });
      options.onInvalid?.();
      return void again();
    }
    if (code === state.get().lastCode) return void again();
    acceptCode(code);
  };

  scan();
  return {
    resetLastCode: () => {
      forgetTimer.cancel();
      state.patch({ lastCode: "", lastScanTime: 0 });
    },
    stop: () => {
      state.patch({ stopped: true });
      nextTimer.cancel();
      forgetTimer.cancel();
    },
  };
};
