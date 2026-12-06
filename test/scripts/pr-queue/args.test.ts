import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { PR_QUEUE_USAGE, parsePrQueueArgs } from "#scripts/pr-queue/args.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

describe("reading the PR queue report's arguments", () => {
  it("asks for the grouped report on this repo by default", () => {
    expect(parsePrQueueArgs([])).toEqual({ help: false, json: false });
  });

  it("asks for JSON", () => {
    expect(parsePrQueueArgs(["--json"])).toEqual({ help: false, json: true });
  });

  it("takes the repo that follows --repo", () => {
    expect(parsePrQueueArgs(["--repo", "owner/name"])).toEqual({
      help: false,
      json: false,
      repo: "owner/name",
    });
  });

  it("takes a repo value that looks like a flag", () => {
    expect(parsePrQueueArgs(["--repo", "--json"]).repo).toBe("--json");
  });

  it("keeps an empty repo value rather than working the repo out", () => {
    expect(parsePrQueueArgs(["--repo", ""]).repo).toBe("");
  });

  it("asks for help with either spelling", () => {
    expect(parsePrQueueArgs(["-h"]).help).toBe(true);
    expect(parsePrQueueArgs(["--help"]).help).toBe(true);
  });

  it("reads several arguments together", () => {
    expect(parsePrQueueArgs(["--json", "--repo", "a/b", "--help"])).toEqual({
      help: true,
      json: true,
      repo: "a/b",
    });
  });

  it("names an argument it does not know", () => {
    expect(parsePrQueueArgs(["--nope"]).error).toBe("Unknown argument: --nope");
  });

  it("strips control characters from an argument it echoes back", () => {
    expect(parsePrQueueArgs(["--[31mred"]).error).toBe(
      "Unknown argument: --[31mred",
    );
  });

  it("keeps the first mistake and stops reading", () => {
    expect(parsePrQueueArgs(["--nope", "--json"])).toEqual({
      error: "Unknown argument: --nope",
      help: false,
      json: false,
    });
  });

  it("says --repo needs a value when nothing follows it", () => {
    expect(parsePrQueueArgs(["--repo"])).toEqual({
      error: "--repo requires a value",
      help: false,
      json: false,
    });
  });

  it("keeps an earlier mistake rather than the missing repo value", () => {
    expect(parsePrQueueArgs(["--nope", "--repo"]).error).toBe(
      "Unknown argument: --nope",
    );
  });

  it("the help text names every option", () => {
    expectIncludesAll(PR_QUEUE_USAGE, [
      "--json",
      "--repo owner/name",
      "-h, --help",
    ]);
  });
});
