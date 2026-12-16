import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  CPD_SCANS,
  combinedCpdExitCode,
  cpdWorkerCount,
  jscpdEnv,
  scanSpecToOptions,
} from "#scripts/jscpd/scans.ts";

describe("jscpd scan registry and runtime tuning", () => {
  it("orders every scan longest-first with its focus tree", () => {
    expect(CPD_SCANS.map((spec) => [spec.config, spec.focusTree])).toEqual([
      ["cfg/jscpd.renamed.json", undefined],
      ["cfg/jscpd.test.json", undefined],
      ["cfg/jscpd.json", undefined],
      ["cfg/jscpd.helpers.json", "test/test-utils"],
      ["cfg/jscpd.specs.json", "test/specs/support"],
      ["cfg/jscpd.css.json", undefined],
      ["cfg/jscpd.support.json", undefined],
    ]);
  });

  it("caps Rayon threads at two unless RAYON_NUM_THREADS is set", () => {
    expect(jscpdEnv({})).toEqual({ RAYON_NUM_THREADS: "2" });
    expect(jscpdEnv({ RAYON_NUM_THREADS: "" })).toEqual({
      RAYON_NUM_THREADS: "2",
    });
    expect(jscpdEnv({ RAYON_NUM_THREADS: "4" })).toEqual({});
  });

  it("sizes concurrent workers to half the cores, clamped to [1, 3]", () => {
    expect(cpdWorkerCount(1)).toBe(1);
    expect(cpdWorkerCount(2)).toBe(1);
    expect(cpdWorkerCount(3)).toBe(1);
    expect(cpdWorkerCount(4)).toBe(2);
    expect(cpdWorkerCount(6)).toBe(3);
    expect(cpdWorkerCount(16)).toBe(3);
  });

  it("turns a scan spec into jscpd scan options", () => {
    expect(scanSpecToOptions({ config: "cfg/jscpd.json" })).toEqual({
      args: ["--config", "cfg/jscpd.json"],
      config: "cfg/jscpd.json",
      focusTree: undefined,
    });
    expect(
      scanSpecToOptions({
        config: "cfg/jscpd.helpers.json",
        focusTree: "test/test-utils",
      }),
    ).toEqual({
      args: ["--config", "cfg/jscpd.helpers.json"],
      config: "cfg/jscpd.helpers.json",
      focusTree: "test/test-utils",
    });
  });

  it("combines scan exit codes with non-zero subprocess status taking priority", () => {
    expect(
      combinedCpdExitCode([
        { code: 0, failed: false },
        { code: 0, failed: false },
      ]),
    ).toBe(0);
    expect(
      combinedCpdExitCode([
        { code: 0, failed: false },
        { code: 0, failed: true },
      ]),
    ).toBe(1);
    expect(
      combinedCpdExitCode([
        { code: 0, failed: true },
        { code: 2, failed: true },
        { code: 3, failed: true },
      ]),
    ).toBe(2);
  });
});
