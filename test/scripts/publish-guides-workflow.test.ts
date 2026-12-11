import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const WORKFLOW_PATH = ".github/workflows/publish-guides.yml";
const ACTION_PATH = ".github/actions/publish-guide-videos/action.yml";
const BUILD_ACTION_PATH = ".github/actions/build-bunny-script/action.yml";
const RESTORE_WORKFLOW = ".github/workflows/restore-deploy.yml";

/** A GitHub expression, spelled so this file holds no template placeholder. */
const githubValue = (expression: string): string =>
  ["$", "{{ ", expression, " }}"].join("");
const DEPLOY_WORKFLOWS = [
  ".github/workflows/preview.yml",
  ".github/workflows/bunny-deploy.yml",
  ".github/workflows/production-deploy.yml",
  ".github/workflows/release.yml",
  ".github/workflows/deploy-clients.yml",
];

describe("publish guide videos", () => {
  it("publishes both CDNs after a merge and one environment by hand", async () => {
    const workflow = await Deno.readTextFile(WORKFLOW_PATH);

    expectIncludesAll(workflow, [
      "push:",
      "branches: [main]",
      "matrix:",
      `environment: ${githubValue("fromJSON(github.event_name == 'push' && '[\"staging\", \"production\"]' || format('[\"{0}\"]', inputs.environment))")}`,
      `environment: ${githubValue("matrix.environment")}`,
      "uses: $/.github/actions/publish-guide-videos",
      "secrets.BUNNY_ACCESS_KEY",
      "secrets.CDN_URL",
    ]);
    expect(workflow).not.toContain(
      `if: ${githubValue("github.event_name == 'push' || matrix.environment == inputs.environment")}`,
    );
  });

  it("cancels an older publish job for the same environment", async () => {
    const workflow = await Deno.readTextFile(WORKFLOW_PATH);

    expect(workflow).toContain(
      [
        "    concurrency:",
        `      group: publish-guides-${githubValue("matrix.environment")}`,
        "      cancel-in-progress: true",
      ].join("\n"),
    );
  });

  it("the action captures the guide evidence before it publishes", async () => {
    const action = await Deno.readTextFile(ACTION_PATH);

    expect(action).toContain("deno task guide:evidence");
    expect(action).toContain("deno task guide:publish");
    expect(action).toContain("guide_videos:");
    expect(action.indexOf("deno task guide:evidence")).toBeLessThan(
      action.indexOf("deno task guide:publish"),
    );
  });

  it("the build action resolves the current videos without evidence", async () => {
    const action = await Deno.readTextFile(BUILD_ACTION_PATH);

    expectIncludesAll(action, [
      "resolve_guide_videos:",
      "deno task guide:resolve",
      `GUIDE_VIDEOS: ${githubValue("steps.guides.outputs.guide_videos")}`,
    ]);
    expect(action.indexOf("deno task guide:resolve")).toBeLessThan(
      action.indexOf("deno task build:edge"),
    );
    expect(action).not.toContain("deno task guide:evidence");
  });

  for (const path of DEPLOY_WORKFLOWS) {
    it(`${path} builds the resolved videos instead of publishing them`, async () => {
      const workflow = await Deno.readTextFile(path);

      expect(workflow).toContain("uses: $/.github/actions/build-bunny-script");
      expect(workflow).not.toContain("publish-guide-videos");
      expect(workflow).not.toContain("guide_videos:");
      expect(workflow).not.toContain("deno task guide:evidence");
    });
  }

  it("a restore of an old commit builds without the resolve step", async () => {
    const workflow = await Deno.readTextFile(RESTORE_WORKFLOW);

    expect(workflow).toContain('resolve_guide_videos: "false"');
  });
});
