/// <reference lib="dom" />

import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import {
  bindCameraStart,
  decodeQrOrNull,
  startQrCamera,
  stopCameraStream,
} from "#src/ui/client/qr-camera.ts";
import { makeQrImage } from "#test/ui/client/stock-scanner-fixtures.ts";
import {
  createDomInstaller,
  type DomInstaller,
} from "#test-utils/happy-dom.ts";

const makeImage = (): ImageData => ({
  colorSpace: "srgb",
  data: new Uint8ClampedArray(16),
  height: 2,
  width: 2,
});

const stubCanvas2d = (hasContext = true): void => {
  const original = document.createElement.bind(document);
  // single-assignment-ignore: stubs document.createElement for happy-dom canvas
  document.createElement = ((tag: string) => {
    const node = original(tag);
    if (tag === "canvas") {
      Object.defineProperty(node, "getContext", {
        value: () =>
          hasContext
            ? {
                drawImage: () => {},
                getImageData: () => makeImage(),
              }
            : null,
      });
    }
    return node;
  }) as typeof document.createElement;
};

const makeVideo = (readyState: number): HTMLVideoElement => {
  const video = document.createElement("video");
  Object.defineProperty(video, "HAVE_ENOUGH_DATA", { value: 4 });
  Object.defineProperty(video, "readyState", {
    configurable: true,
    value: readyState,
  });
  Object.defineProperty(video, "videoWidth", { value: 2 });
  Object.defineProperty(video, "videoHeight", { value: 2 });
  return video;
};

describe("ui > client > qr-camera", () => {
  const dom: DomInstaller = createDomInstaller();
  afterEach(() => dom.cleanup());

  it("decodes blank QR frames to null and real QR frames to text via jsQR", () => {
    expect(decodeQrOrNull(makeImage())).toBeNull();
    expect(decodeQrOrNull(makeQrImage("whi:demo123"))).toBe("whi:demo123");
  });

  it("stops every active camera track and detaches srcObject", () => {
    dom.installDom("<video id='v'></video>");
    const video = document.getElementById("v") as HTMLVideoElement;
    stopCameraStream(video);
    expect(video.srcObject).toBeNull();

    const state = {
      currentStream: null as unknown,
      stopped: 0,
    };
    const stopTrack = (): void => {
      // single-assignment-ignore: counts fake track stop calls in test
      state.stopped += 1;
    };
    // single-assignment-ignore: seeds fake MediaStream handle for test
    state.currentStream = {
      getTracks: () => [{ stop: stopTrack }, { stop: stopTrack }],
    };
    Object.defineProperty(video, "srcObject", {
      configurable: true,
      get: () => state.currentStream,
      set: (value: unknown) => {
        // single-assignment-ignore: tracks fake video.srcObject detachment in test
        state.currentStream = value;
      },
    });
    stopCameraStream(video);
    expect(state.stopped).toBe(2);
    expect(state.currentStream).toBeNull();
  });

  it("throws when canvas has no 2d context", () => {
    dom.installDom("<video id='v'></video>");
    stubCanvas2d(false);
    expect(() =>
      startQrCamera(makeVideo(4), { onCode: () => Promise.resolve() }),
    ).toThrow("The canvas gives no 2d context");
  });

  it("polls frames, suppresses duplicates until resetLastCode/forgetDelay, handles extract invalid and errors, and stops cleanly", async () => {
    using time = new FakeTime();
    dom.installDom("<video id='v'></video>");
    stubCanvas2d(true);
    const video = makeVideo(0);
    const seen: string[] = [];
    const errors: unknown[] = [];
    const counters = { idx: 0, invalid: 0 };
    const frames: Array<string | null> = [
      null,
      "bad",
      "ok:1",
      "ok:1",
      "ok:1",
      "ok:1",
      "ok:2",
    ];

    const loop = startQrCamera(video, {
      cooldownMs: 0,
      decode: () => {
        const frame = frames[counters.idx] ?? null;
        // single-assignment-ignore: advances synthetic frame index in test
        counters.idx += 1;
        return frame;
      },
      extract: (raw) => (raw.startsWith("ok:") ? raw : null),
      forgetDelayMs: 15,
      intervalMs: 10,
      onCode: (code) => {
        // single-assignment-ignore: records decoded frames for test assertion
        seen.push(code);
        if (code === "ok:2") return Promise.reject(new Error("boom"));
        return Promise.resolve();
      },
      onError: (err) => {
        // single-assignment-ignore: records callback errors for test assertion
        errors.push(err);
      },
      onInvalid: () => {
        // single-assignment-ignore: counts invalid frames for test assertion
        counters.invalid += 1;
      },
    });

    // Video starts not ready (readyState=0), then becomes ready.
    await time.tickAsync(10);
    expect(counters.idx).toBe(0);
    Object.defineProperty(video, "readyState", { value: 4 });
    // Frame 0: null (skipped), frame 1: invalid.
    await time.tickAsync(10);
    await time.tickAsync(10);
    expect(counters.invalid).toBe(1);
    // Frame 2: ok:1 accepted, frame 3: duplicate suppressed.
    await time.tickAsync(10);
    await time.tickAsync(10);
    expect(seen).toEqual(["ok:1"]);
    // Forget delay clears lastCode before frame 4 arrives.
    await time.tickAsync(10);
    expect(seen).toEqual(["ok:1", "ok:1"]);
    // Explicit reset clears lastCode before the next forget delay fires.
    loop.resetLastCode();
    await time.tickAsync(10);
    expect(seen).toEqual(["ok:1", "ok:1", "ok:1"]);
    // Frame 6: ok:2 rejects and routes to onError.
    await time.tickAsync(10);
    loop.stop();

    expect(counters.invalid).toBe(1);
    expect(seen).toEqual(["ok:1", "ok:1", "ok:1", "ok:2"]);
    expect(errors).toHaveLength(1);
  });

  it("wires bindCameraStart (denied, granted, default pagehide) and stops cleanly while onCode is pending", async () => {
    using time = new FakeTime();
    dom.installDom(
      "<video id='v' class='hidden'></video><button id='start' type='button'></button>",
    );
    stubCanvas2d(true);
    const video = document.getElementById("v") as HTMLVideoElement;
    const startBtn = document.getElementById("start") as HTMLButtonElement;
    const streamState = { current: null as unknown, stopped: 0 };
    Object.defineProperty(video, "srcObject", {
      configurable: true,
      get: () => streamState.current,
      set: (value: unknown) => {
        // single-assignment-ignore: fake video.srcObject property for test
        streamState.current = value;
      },
    });
    Object.defineProperty(video, "play", {
      value: () => Promise.resolve(),
    });
    const fakeStream = {
      getTracks: () => [
        {
          stop: () => {
            // single-assignment-ignore: count track stop calls in test
            streamState.stopped += 1;
          },
        },
      ],
    };
    const camState = { allow: false, started: 0 };
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: () =>
          camState.allow
            ? Promise.resolve(fakeStream)
            : Promise.reject(new Error("denied")),
      },
    });
    const messages: string[] = [];
    bindCameraStart(video, startBtn, {
      deniedText: "Camera denied",
      onStarted: () => {
        // single-assignment-ignore: count camera start callbacks in test
        camState.started += 1;
      },
      say: (text) => {
        // single-assignment-ignore: record camera status banners in test
        messages.push(text);
      },
      scanningText: "Scanning",
    });

    startBtn.click();
    await time.runMicrotasks();
    expect(messages).toContain("Camera denied");
    expect(camState.started).toBe(0);

    // single-assignment-ignore: allow camera permission for second click
    camState.allow = true;
    startBtn.click();
    await time.runMicrotasks();
    expect(camState.started).toBe(1);
    expect(messages).toContain("Scanning");
    expect(startBtn.classList.contains("hidden")).toBe(true);

    document.dispatchEvent(new Event("pagehide"));
    expect(streamState.stopped).toBe(1);
    expect(streamState.current).toBeNull();

    // Stop loop while an async onCode callback is still in flight (without extract).
    const deferred = Promise.withResolvers<void>();
    const rawSeen: string[] = [];
    const loop = startQrCamera(makeVideo(4), {
      cooldownMs: 0,
      decode: () => "whi:plain",
      intervalMs: 1,
      onCode: (code) => {
        // single-assignment-ignore: collect decoded raw QR codes in test
        rawSeen.push(code);
        return deferred.promise;
      },
    });
    loop.stop();
    deferred.resolve();
    await time.runMicrotasks();
    expect(rawSeen).toEqual(["whi:plain"]);
  });
});
