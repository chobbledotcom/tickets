// effects: pure
/// <reference lib="dom" />
/**
 * Shared browser camera QR decode loop used by both the ticket check-in door
 * scanner (`/scanner.js`) and the warehouse scanner (`/stock-scanner.js`).
 */

import jsQRModule from "jsqr";
import * as v from "valibot";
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
  // single-assignment-ignore: detach DOM media stream
  video.srcObject = null;
};

const openCameraStream = async (video: HTMLVideoElement): Promise<boolean> => {
  try {
    // single-assignment-ignore: attach camera stream to video element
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
  const state = {
    forgetTimer: 0,
    lastCode: "",
    lastScanTime: 0,
    nextTimer: 0,
    processing: false,
    stopped: false,
  };

  const again = (): void => {
    if (state.stopped) return;
    // single-assignment-ignore: browser timer handle state
    state.nextTimer = setTimeout(scan, intervalMs);
  };

  const decode = options.decode ?? decodeQrOrNull;

  const frameCodeOrNull = (): string | null => {
    // single-assignment-ignore: sync canvas to video dimensions
    canvas.width = video.videoWidth;
    // single-assignment-ignore: sync canvas to video dimensions
    canvas.height = video.videoHeight;
    ctx.drawImage(video, 0, 0);
    return decode(ctx.getImageData(0, 0, canvas.width, canvas.height));
  };

  const settle = async (code: string): Promise<void> => {
    try {
      await options.onCode(code);
    } catch (error: unknown) {
      options.onError?.(error);
    } finally {
      // single-assignment-ignore: clear camera processing gate
      state.processing = false;
      again();
    }
  };

  const nextRawCode = (): string | null => {
    const cooling = Date.now() - state.lastScanTime < cooldownMs;
    const waiting = video.readyState < video.HAVE_ENOUGH_DATA;
    return waiting || state.processing || cooling ? null : frameCodeOrNull();
  };

  const acceptCode = (code: string): void => {
    // single-assignment-ignore: record cooldown timestamp
    state.lastScanTime = Date.now();
    // single-assignment-ignore: serialize in-flight frame callback
    state.processing = true;
    // single-assignment-ignore: suppress duplicate frame rescans
    state.lastCode = code;
    clearTimeout(state.forgetTimer);
    // single-assignment-ignore: browser timer handle state
    state.forgetTimer = setTimeout(() => {
      // single-assignment-ignore: expire duplicate frame guard
      state.lastCode = "";
    }, forgetDelayMs);
    void settle(code);
  };

  const scan = (): void => {
    const raw = nextRawCode();
    if (raw === null) return void again();
    const code = options.extract ? options.extract(raw) : raw;
    if (code === null) {
      // single-assignment-ignore: record cooldown timestamp
      state.lastScanTime = Date.now();
      options.onInvalid?.();
      return void again();
    }
    if (code === state.lastCode) return void again();
    acceptCode(code);
  };

  scan();
  return {
    resetLastCode: () => {
      clearTimeout(state.forgetTimer);
      // single-assignment-ignore: reset duplicate frame guard
      state.lastCode = "";
      // single-assignment-ignore: reset cooldown timestamp
      state.lastScanTime = 0;
    },
    stop: () => {
      // single-assignment-ignore: stop camera polling loop
      state.stopped = true;
      clearTimeout(state.nextTimer);
      clearTimeout(state.forgetTimer);
    },
  };
};
