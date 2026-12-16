import { expect } from "@std/expect";
import { join } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { withTempDirectory } from "#scripts/cleanup.ts";
import { stateCell } from "#scripts/fp.ts";
import {
  type ScreencastHost,
  startScreencast,
  withScreencast,
} from "#scripts/guides/record/screencast.ts";
import type { CDPSession } from "#scripts/playwright.ts";

const VIEWPORT = { height: 600, width: 800 };
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const JPEG_BASE64 = JPEG_BYTES.toBase64();

interface ScreencastEvent {
  data: string;
  metadata: { timestamp?: number };
  sessionId: number;
}

interface FakeCdpOptions {
  readonly detachError?: Error;
  readonly onStart?: (emit: (event: ScreencastEvent) => void) => void;
  readonly startError?: Error;
  readonly stopError?: Error;
}

const fakeScreencastPage = (options: FakeCdpOptions = {}) => {
  const calls = stateCell<readonly string[]>([]);
  const listener = stateCell<((event: ScreencastEvent) => void) | null>(null);
  const record = (entry: string) => {
    calls.update((list) => [...list, entry]);
  };
  const emit = (event: ScreencastEvent): void => {
    listener.get()?.(event);
  };
  const cdp: CDPSession = {
    detach: (): Promise<void> => {
      record("detach");
      return options.detachError
        ? Promise.reject(options.detachError)
        : Promise.resolve();
    },
    on: (name, handler) => {
      if (name === "Page.screencastFrame") listener.write(handler);
      return cdp;
    },
    send: (method, params): Promise<unknown> => {
      if (method === "Page.startScreencast") {
        record("start");
        if (options.startError) return Promise.reject(options.startError);
        options.onStart?.(emit);
        return Promise.resolve();
      }
      if (method === "Page.stopScreencast") {
        record("stop");
        return options.stopError
          ? Promise.reject(options.stopError)
          : Promise.resolve();
      }
      record(`ack:${String(params?.sessionId ?? 0)}`);
      return Promise.resolve();
    },
  };
  const page: ScreencastHost<unknown> = {
    context: () => ({
      newCDPSession: () => Promise.resolve(cdp),
    }),
  };
  return { calls, emit, page };
};

describe("guide screencast", () => {
  it("detaches the CDP session when Page.startScreencast fails", async () => {
    await withTempDirectory({ prefix: "screencast-test-" }, async (dir) => {
      const startError = new Error("start failed");
      const { calls, page } = fakeScreencastPage({ startError });

      await expect(startScreencast(page, dir, VIEWPORT)).rejects.toBe(
        startError,
      );
      expect(calls.get()).toEqual(["start", "detach"]);
    });
  });

  it("preserves both start and detach errors when both fail", async () => {
    await withTempDirectory({ prefix: "screencast-test-" }, async (dir) => {
      const startError = new Error("start failed");
      const detachError = new Error("detach failed");
      const { calls, page } = fakeScreencastPage({ detachError, startError });

      const error = await startScreencast(page, dir, VIEWPORT).catch(
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors).toEqual([
        startError,
        detachError,
      ]);
      expect(calls.get()).toEqual(["start", "detach"]);
    });
  });

  it("rejects immediately and cleans up when the first frame fails to write", async () => {
    await withTempDirectory({ prefix: "screencast-test-" }, async (dir) => {
      const { calls, page } = fakeScreencastPage({
        onStart: (emit) => {
          emit({ data: "", metadata: { timestamp: 10 }, sessionId: 1 });
        },
      });

      await expect(startScreencast(page, dir, VIEWPORT)).rejects.toThrow(
        "Chrome sent an empty screen frame",
      );
      expect(calls.get()).toEqual(["start", "stop", "detach"]);
    });
  });

  it("records a later frame error and surfaces it on stop while still detaching", async () => {
    await withTempDirectory({ prefix: "screencast-test-" }, async (dir) => {
      const { calls, emit, page } = fakeScreencastPage({
        onStart: (sendFrame) => {
          sendFrame({
            data: JPEG_BASE64,
            metadata: { timestamp: 10 },
            sessionId: 1,
          });
        },
      });
      const screencast = await startScreencast(page, dir, VIEWPORT);

      // Fail on frame 2, then send frame 3 while stop has not been called yet.
      emit({ data: "", metadata: { timestamp: 11 }, sessionId: 2 });
      emit({ data: JPEG_BASE64, metadata: { timestamp: 12 }, sessionId: 3 });
      await new Promise((resolve) => setTimeout(resolve, 10));

      await expect(screencast.stop()).rejects.toThrow(
        "Chrome sent an empty screen frame",
      );
      expect(calls.get()).toEqual(["start", "ack:1", "stop", "detach"]);
    });
  });

  it("awaits writes and detaches even when Page.stopScreencast fails", async () => {
    await withTempDirectory({ prefix: "screencast-test-" }, async (dir) => {
      const stopError = new Error("stop failed");
      const { calls, emit, page } = fakeScreencastPage({
        onStart: (sendFrame) => {
          sendFrame({
            data: JPEG_BASE64,
            metadata: { timestamp: 10 },
            sessionId: 1,
          });
        },
        stopError,
      });
      const screencast = await startScreencast(page, dir, VIEWPORT);
      emit({ data: JPEG_BASE64, metadata: {}, sessionId: 2 });

      await expect(screencast.stop()).rejects.toBe(stopError);
      expect(calls.get()).toEqual([
        "start",
        "ack:1",
        "stop",
        "ack:2",
        "detach",
      ]);
      expect(screencast.frames.map((frame) => frame.file)).toEqual([
        "frame-00001.jpg",
        "frame-00002.jpg",
      ]);
      expect(await Deno.readFile(join(dir, "frame-00001.jpg"))).toEqual(
        JPEG_BYTES,
      );
    });
  });

  it("stops and detaches when no first frame arrives within 10 seconds", async () => {
    await withTempDirectory({ prefix: "screencast-test-" }, async (dir) => {
      const started = Promise.withResolvers<void>();
      const { calls, page } = fakeScreencastPage({
        onStart: () => {
          started.resolve();
        },
      });
      using time = new FakeTime();

      const starting = startScreencast(page, dir, VIEWPORT);
      const outcome = starting.catch((error: unknown) => error);
      await started.promise;
      await time.runMicrotasks();
      await time.tickAsync(10_000);

      const error = await outcome;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(
        "Chrome sent no screen frame within 10 seconds",
      );
      expect(calls.get()).toEqual(["start", "stop", "detach"]);
    });
  });

  it("tracks elapsed time and stops the stream after withScreencast finishes", async () => {
    await withTempDirectory({ prefix: "screencast-test-" }, async (dir) => {
      const { calls, page } = fakeScreencastPage({
        onStart: (sendFrame) => {
          sendFrame({
            data: JPEG_BASE64,
            metadata: {},
            sessionId: 1,
          });
        },
      });

      const elapsed = await withScreencast(
        { outputDir: dir, page, viewport: VIEWPORT },
        (screencast) => Promise.resolve(screencast.now()),
      );

      expect(elapsed).toBeGreaterThanOrEqual(0);
      expect(calls.get()).toEqual(["start", "ack:1", "stop", "detach"]);
    });
  });
});
