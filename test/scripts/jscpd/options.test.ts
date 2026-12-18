import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { cpdRunMode, scanOptions } from "#scripts/jscpd/options.ts";

describe("scanOptions", () => {
  it("forwards every other argument to jscpd and reads the config", () => {
    expect(
      scanOptions([
        "--config",
        "cfg/jscpd.json",
        "--reporters",
        "json",
        "--output",
        ".jscpd-report",
      ]),
    ).toEqual({
      args: [
        "--config",
        "cfg/jscpd.json",
        "--reporters",
        "json",
        "--output",
        ".jscpd-report",
      ],
      config: "cfg/jscpd.json",
      focusTree: undefined,
    });
  });

  it("reads a config in the joined form and hands jscpd the spaced form", () => {
    expect(scanOptions(["--config=cfg/jscpd.json"]).args).toEqual([
      "--config",
      "cfg/jscpd.json",
    ]);
  });

  it("reads and drops --focus-tree in either form", () => {
    expect(
      scanOptions([
        "--config",
        "cfg/jscpd.helpers.json",
        "--focus-tree",
        "test/test-utils",
      ]),
    ).toEqual({
      args: ["--config", "cfg/jscpd.helpers.json"],
      config: "cfg/jscpd.helpers.json",
      focusTree: "test/test-utils",
    });
    expect(
      scanOptions([
        "--focus-tree=test/specs/support",
        "--config",
        "cfg/jscpd.specs.json",
      ]),
    ).toEqual({
      args: ["--config", "cfg/jscpd.specs.json"],
      config: "cfg/jscpd.specs.json",
      focusTree: "test/specs/support",
    });
  });

  it("refuses a scan with no config", () => {
    expect(() => scanOptions(["--reporters", "json"])).toThrow(
      "scripts/cpd.ts needs --config <file>",
    );
  });

  it("refuses every flag that names no value", () => {
    const refusals: [args: string[], message: string][] = [
      [["--config"], "--config needs a path."],
      [["--config", "--focus-tree"], "--config needs a path."],
      [
        ["--config", "jscpd.json", "--focus-tree"],
        "--focus-tree needs a path.",
      ],
      [
        ["--config", "jscpd.json", "--focus-tree="],
        "--focus-tree needs a path.",
      ],
      [
        ["--config", "jscpd.json", "--focus-tree", "--silent"],
        "--focus-tree needs a path.",
      ],
    ];
    for (const [args, message] of refusals) {
      expect(() => scanOptions(args)).toThrow(message);
    }
  });
});

describe("cpdRunMode", () => {
  it("selects all-scans mode only when --all stands alone", () => {
    expect(cpdRunMode(["--all"])).toEqual({ kind: "all" });
    expect(cpdRunMode(["--config", "cfg/jscpd.json"])).toEqual({
      kind: "single",
      options: {
        args: ["--config", "cfg/jscpd.json"],
        config: "cfg/jscpd.json",
        focusTree: undefined,
      },
    });
  });

  it("refuses --all combined with any other argument or joined value", () => {
    for (const args of [
      ["--all", "--config", "cfg/jscpd.json"],
      ["--config", "cfg/jscpd.json", "--all"],
      ["--all=true"],
    ]) {
      expect(() => cpdRunMode(args)).toThrow(
        "scripts/cpd.ts --all takes no other arguments",
      );
    }
  });
});
