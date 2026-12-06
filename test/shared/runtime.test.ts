import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { buildRuntimeInfo, type RuntimeGlobals } from "#shared/runtime.ts";

describe("runtime", () => {
  describe("buildRuntimeInfo runtime detection", () => {
    it("reports bunny when the Bunny global is present", () => {
      const g: RuntimeGlobals = { Bunny: {}, Deno: { build: { os: "linux" } } };
      expect(buildRuntimeInfo(g).runtime).toBe("bunny");
    });

    it("reports deno when Deno.build is present", () => {
      const g: RuntimeGlobals = { Deno: { build: { os: "linux" } } };
      expect(buildRuntimeInfo(g).runtime).toBe("deno");
    });

    it("reports node when only process.versions.node is present", () => {
      const g: RuntimeGlobals = { process: { versions: { node: "20.11.0" } } };
      expect(buildRuntimeInfo(g).runtime).toBe("node");
    });

    it("reports unknown when no runtime globals are present", () => {
      expect(buildRuntimeInfo({}).runtime).toBe("unknown");
    });
  });

  describe("buildRuntimeInfo field extraction", () => {
    it("extracts every field from a fully-populated Deno global", () => {
      const g: RuntimeGlobals = {
        Deno: {
          build: { arch: "aarch64", os: "darwin" },
          version: { deno: "2.8.3", typescript: "5.9.0", v8: "13.1.0" },
        },
        navigator: { userAgent: "Deno/2.8.3" },
      };
      expect(buildRuntimeInfo(g)).toEqual({
        arch: "aarch64",
        denoVersion: "2.8.3",
        nodeCompatVersion: "",
        os: "darwin",
        runtime: "deno",
        typescriptVersion: "5.9.0",
        userAgent: "Deno/2.8.3",
        v8Version: "13.1.0",
      });
    });

    it("falls back to process.versions.v8 when Deno has no version", () => {
      const g: RuntimeGlobals = {
        process: { versions: { node: "20.11.0", v8: "11.3.244" } },
      };
      const info = buildRuntimeInfo(g);
      expect(info.v8Version).toBe("11.3.244");
      expect(info.nodeCompatVersion).toBe("20.11.0");
    });

    it("defaults all metadata to empty strings when globals are bare", () => {
      const g: RuntimeGlobals = { Deno: { build: {}, version: {} } };
      expect(buildRuntimeInfo(g)).toEqual({
        arch: "",
        denoVersion: "",
        nodeCompatVersion: "",
        os: "",
        runtime: "deno",
        typescriptVersion: "",
        userAgent: "",
        v8Version: "",
      });
    });
  });
});
