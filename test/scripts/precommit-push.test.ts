import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import {
  formatPushPrompt,
  getPushPromptContext,
  promptToPushCheckedInChanges,
  shouldPushFromAnswer,
} from "#scripts/precommit/push.ts";
import type { CapturedOutput } from "#scripts/process.ts";
import { capturedFail, capturedOk } from "#test-utils/captured-output.ts";

const fail = (code: number, stdout = "", stderr = ""): CapturedOutput =>
  capturedFail(code, stderr, stdout);

const runFrom = (responses: readonly CapturedOutput[]) => {
  const iter = responses.values();
  return (_cmd: string[]): Promise<CapturedOutput> =>
    Promise.resolve(iter.next().value ?? fail(128));
};

const pushReady = (): CapturedOutput[] => [
  capturedOk("true\n"),
  capturedOk(""),
  capturedOk("Ready\n"),
  capturedOk("origin/feature\n"),
  capturedOk("1\n"),
  capturedOk("git@github.com:chobbledotcom/tickets.git\n"),
  capturedOk("feature\n"),
];

const runPushPrompt = (
  overrides: Partial<Parameters<typeof promptToPushCheckedInChanges>[0]>,
): Promise<boolean> =>
  promptToPushCheckedInChanges({
    confirm: () => Promise.resolve(true),
    isInteractive: () => true,
    push: () => Promise.resolve(capturedOk()),
    run: runFrom([]),
    ...overrides,
  });

describe("precommit push prompt", () => {
  test("builds prompt context for a clean branch with unpushed commits", async () => {
    const run = spy(
      runFrom([
        capturedOk("true\n"),
        capturedOk(""),
        capturedOk("Ship the hook\n\nBody\n"),
        capturedOk("origin/feature\n"),
        capturedOk("2\n"),
        capturedOk("git@github.com:chobbledotcom/tickets.git\n"),
        capturedOk("feature\n"),
      ]),
    );

    await expect(getPushPromptContext(run)).resolves.toEqual({
      branchName: "feature",
      commitMessage: "Ship the hook\n\nBody",
      originUrl: "git@github.com:chobbledotcom/tickets.git",
      unpushedCommits: 2,
    });
    expect(run.calls.map((call) => call.args[0])).toEqual([
      ["git", "rev-parse", "--is-inside-work-tree"],
      ["git", "status", "--porcelain"],
      ["git", "log", "-1", "--format=%B"],
      [
        "git",
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{upstream}",
      ],
      ["git", "rev-list", "--count", "origin/feature..HEAD"],
      ["git", "remote", "get-url", "origin"],
      ["git", "rev-parse", "--abbrev-ref", "HEAD"],
    ]);
  });

  test("uses origin main as a fallback when no upstream exists", async () => {
    const run = runFrom([
      capturedOk("true\n"),
      capturedOk(""),
      capturedOk("Ship local branch\n"),
      fail(128),
      capturedOk("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n"),
      capturedOk("1\n"),
      capturedOk("git@github.com:chobbledotcom/tickets.git\n"),
      capturedOk("feature\n"),
    ]);

    await expect(getPushPromptContext(run)).resolves.toEqual({
      branchName: "feature",
      commitMessage: "Ship local branch",
      originUrl: "git@github.com:chobbledotcom/tickets.git",
      unpushedCommits: 1,
    });
  });

  test("assumes one unpushed commit when no comparison ref exists", async () => {
    const run = runFrom([
      capturedOk("true\n"),
      capturedOk(""),
      capturedOk("Initial branch commit\n"),
      fail(128),
      fail(128),
      capturedOk("git@github.com:chobbledotcom/tickets.git\n"),
      capturedOk("feature\n"),
    ]);

    await expect(getPushPromptContext(run)).resolves.toEqual({
      branchName: "feature",
      commitMessage: "Initial branch commit",
      originUrl: "git@github.com:chobbledotcom/tickets.git",
      unpushedCommits: 1,
    });
  });

  test("does not build context outside a git work tree", async () => {
    const run = (_cmd: string[]): Promise<CapturedOutput> =>
      Promise.resolve(fail(128));
    await expect(getPushPromptContext(run)).resolves.toBeUndefined();
  });

  test("does not build context when the worktree is dirty", async () => {
    const run = runFrom([
      capturedOk("true\n"),
      capturedOk(" M scripts/precommit.ts\n"),
    ]);
    await expect(getPushPromptContext(run)).resolves.toBeUndefined();
  });

  test("does not build context when there is no commit message", async () => {
    const run = runFrom([
      capturedOk("true\n"),
      capturedOk(""),
      capturedOk("\n"),
    ]);
    await expect(getPushPromptContext(run)).resolves.toBeUndefined();
  });

  test("does not build context when there are no unpushed commits", async () => {
    const run = runFrom([
      capturedOk("true\n"),
      capturedOk(""),
      capturedOk("Already pushed\n"),
      capturedOk("origin/feature\n"),
      capturedOk("0\n"),
    ]);
    await expect(getPushPromptContext(run)).resolves.toBeUndefined();
  });

  test("does not build context when unpushed count is blank", async () => {
    const run = runFrom([
      capturedOk("true\n"),
      capturedOk(""),
      capturedOk("Blank count\n"),
      capturedOk("origin/feature\n"),
      capturedOk("\n"),
    ]);
    await expect(getPushPromptContext(run)).resolves.toBeUndefined();
  });

  test("does not build context when unpushed count is invalid", async () => {
    const run = runFrom([
      capturedOk("true\n"),
      capturedOk(""),
      capturedOk("Bad count\n"),
      capturedOk("origin/feature\n"),
      capturedOk("many\n"),
    ]);
    await expect(getPushPromptContext(run)).resolves.toBeUndefined();
  });

  test("does not build context without an origin remote", async () => {
    const run = runFrom([
      capturedOk("true\n"),
      capturedOk(""),
      capturedOk("No origin\n"),
      capturedOk("origin/feature\n"),
      capturedOk("1\n"),
      fail(128),
      capturedOk("feature\n"),
    ]);
    await expect(getPushPromptContext(run)).resolves.toBeUndefined();
  });

  test("does not build context for a detached head", async () => {
    const run = runFrom([
      capturedOk("true\n"),
      capturedOk(""),
      capturedOk("Detached\n"),
      capturedOk("origin/feature\n"),
      capturedOk("1\n"),
      capturedOk("git@github.com:chobbledotcom/tickets.git\n"),
      capturedOk("HEAD\n"),
    ]);
    await expect(getPushPromptContext(run)).resolves.toBeUndefined();
  });

  test("formats push prompts with commit counts and subjects", () => {
    expect(
      formatPushPrompt({
        branchName: "feature",
        commitMessage: "Ship the hook\n\nBody",
        originUrl: "git@github.com:chobbledotcom/tickets.git",
        unpushedCommits: 2,
      }),
    ).toBe(
      "Push 2 commits from feature to git@github.com:chobbledotcom/tickets.git? (Ship the hook) [y/N] ",
    );
    expect(
      formatPushPrompt({
        branchName: "feature",
        commitMessage: "",
        originUrl: "git@github.com:chobbledotcom/tickets.git",
        unpushedCommits: 1,
      }),
    ).toBe(
      "Push 1 commit from feature to git@github.com:chobbledotcom/tickets.git? [y/N] ",
    );
  });

  test("accepts only explicit yes answers", () => {
    expect(shouldPushFromAnswer("y\n")).toBe(true);
    expect(shouldPushFromAnswer("YES")).toBe(true);
    expect(shouldPushFromAnswer("no")).toBe(false);
    expect(shouldPushFromAnswer("")).toBe(false);
  });

  test("skips pushing when not interactive", async () => {
    const push = spy((_cmd: string[]) => Promise.resolve(capturedOk()));
    await expect(
      runPushPrompt({ isInteractive: () => false, push }),
    ).resolves.toBe(true);
    expect(push.calls.length).toBe(0);
  });

  test("skips pushing when there is no prompt context", async () => {
    const push = spy((_cmd: string[]) => Promise.resolve(capturedOk()));
    await expect(runPushPrompt({ push })).resolves.toBe(true);
    expect(push.calls.length).toBe(0);
  });

  test("skips pushing when the user declines", async () => {
    const push = spy((_cmd: string[]) => Promise.resolve(capturedOk()));
    await expect(
      runPushPrompt({
        confirm: () => Promise.resolve(false),
        push,
        run: runFrom(pushReady()),
      }),
    ).resolves.toBe(true);
    expect(push.calls.length).toBe(0);
  });

  test("pushes when the user confirms", async () => {
    const push = spy((_cmd: string[]) => Promise.resolve(capturedOk()));
    await expect(
      runPushPrompt({ push, run: runFrom(pushReady()) }),
    ).resolves.toBe(true);
    expect(push.calls.map((call) => call.args[0])).toEqual([["git", "push"]]);
  });

  test("reports push failure", async () => {
    await expect(
      runPushPrompt({
        push: () => Promise.resolve(fail(1)),
        run: runFrom(pushReady()),
      }),
    ).resolves.toBe(false);
  });
});
