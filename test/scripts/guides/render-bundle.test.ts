import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type * as esbuild from "esbuild";
import { stateCell } from "#scripts/fp.ts";
import { bundleGuideRenderer } from "#scripts/guides/render/bundle.ts";

const makeBundler = (
  build: () => Promise<esbuild.BuildResult>,
  stop: () => Promise<void>,
): Pick<typeof esbuild, "build" | "stop"> => ({
  build: build as typeof esbuild.build,
  stop,
});

describe("bundleGuideRenderer", () => {
  it("bundles the real guide renderer module with esbuild", async () => {
    const bundled = await bundleGuideRenderer();
    expect(bundled).toContain("renderAt");
  });

  it("awaits esbuild.stop when the build throws", async () => {
    const buildError = new Error("esbuild failed");
    const stopDone = stateCell(false);
    const settled = stateCell(false);
    const stopGate = Promise.withResolvers<void>();
    const bundler = makeBundler(
      () => Promise.reject(buildError),
      async () => {
        await stopGate.promise;
        stopDone.write(true);
      },
    );

    const outcome = bundleGuideRenderer(bundler).catch((error: unknown) => {
      settled.write(true);
      return error;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled.get()).toBe(false);
    expect(stopDone.get()).toBe(false);

    stopGate.resolve();
    const error = await outcome;
    expect(error).toBe(buildError);
    expect(stopDone.get()).toBe(true);
  });

  it("preserves both build and stop errors without masking", async () => {
    const buildError = new Error("esbuild failed");
    const stopError = new Error("stop failed");
    const bundler = makeBundler(
      () => Promise.reject(buildError),
      () => Promise.reject(stopError),
    );

    const error = await bundleGuideRenderer(bundler).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([buildError, stopError]);
  });

  it("throws and stops esbuild when esbuild returns no output files", async () => {
    const stopped = stateCell(false);
    const bundler = makeBundler(
      () =>
        Promise.resolve({
          errors: [],
          mangleCache: undefined,
          metafile: undefined,
          outputFiles: undefined,
          warnings: [],
        }),
      () => {
        stopped.write(true);
        return Promise.resolve();
      },
    );

    await expect(bundleGuideRenderer(bundler)).rejects.toThrow(
      "esbuild produced no guide renderer bundle",
    );
    expect(stopped.get()).toBe(true);
  });
});
