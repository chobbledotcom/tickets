import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { unique } from "#fp";
import { readCopiedSecrets } from "#scripts/preview/copied-secrets.ts";
import { readSitePlan, readStripeKey } from "#scripts/preview/site-plan.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const WORKFLOW_PATH = ".github/workflows/preview.yml";

/** Every secret the workflow may read. All of them live in the `preview`
 * environment. The list has no production secret. */
const PREVIEW_SECRETS = [
  "BUNNY_STAGING_ACCOUNT_KEY",
  "CDN_BUNNY_STAGING_PULL_ZONE_ID",
  "CDN_BUNNY_STAGING_STORAGE_HOST",
  "CDN_BUNNY_STAGING_STORAGE_ZONE_KEY",
  "CDN_BUNNY_STAGING_STORAGE_ZONE_NAME",
  "CDN_STAGING_URL",
  "HOST_EMAIL_API_KEY",
  "HOST_EMAIL_FROM_ADDRESS",
  "HOST_EMAIL_PROVIDER",
  "PREVIEW_OWNER_PASSWORD",
  "PREVIEW_OWNER_USERNAME",
  "SQUARE_ACCESS_TOKEN",
  "SQUARE_LOCATION_ID",
  "STAGING_STORAGE_ZONE_KEY",
  "STAGING_STORAGE_ZONE_NAME",
  "STRIPE_SECRET_KEY",
  "SUMUP_API_KEY",
  "SUMUP_MERCHANT_CODE",
];

/** A GitHub expression, built without a template placeholder in the source. */
const githubValue = (expression: string): string =>
  ["$", "{{ ", expression, " }}"].join("");

const readWorkflow = (): Promise<string> => Deno.readTextFile(WORKFLOW_PATH);

const codeOf = (text: string): string =>
  text
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");

/** The text of one job, from its key to the next job. */
const jobText = (text: string, name: string): string => {
  const jobs = codeOf(text).split(/^jobs:\n/m)[1] ?? "";
  const block = jobs
    .split(/^ {2}(?=[\w-]+:)/m)
    .find((job) => job.startsWith(`${name}:`));
  if (block === undefined) throw new Error(`The workflow has no ${name} job`);
  return block;
};

/** The text of one step of a job, from its name to the next step. */
const stepText = (job: string, name: string): string => {
  const step = job
    .split(/^ {6}- (?=name: )/m)
    .find((text) => text.startsWith(`name: ${name}\n`));
  if (step === undefined) throw new Error(`The job has no step ${name}`);
  return step;
};

/** Variables the preview scripts read that are not secrets. The libsql
 *  package reads its build flag when it loads. */
const NON_SECRET_ENV = ["LIBSQL_JS_DEV"];

/** The variables that name the Bunny key. The key has another secret name. */
const BUNNY_KEYS = ["BUNNY_ACCESS_KEY", "BUNNY_API_KEY"];

type ReadNames = (getEnv: (key: string) => string | undefined) => unknown;

/** A step that runs a preview script: its job, its name, the reader of its
 * variables, and the variables that the reader does not ask for. */
const SCRIPT_STEPS: [
  job: string,
  name: string,
  readNames: ReadNames,
  keys: string[],
][] = [
  ["deploy", "Create or complete the preview", readCopiedSecrets, BUNNY_KEYS],
  ["deploy", "Set up the preview", readSitePlan, []],
  ["cleanup", "Delete the preview", readStripeKey, BUNNY_KEYS],
  ["reset", "Delete the preview", readStripeKey, BUNNY_KEYS],
];

/** The variable names that a reader asks for. */
const requestedBy = (read: ReadNames): string[] => {
  const asked: string[] = [];
  read((name) => {
    asked.push(name);
    return "";
  });
  return asked;
};

/** The sorted variable names that a step lets `deno run` read. */
const allowedEnv = (step: string): string[] =>
  (step.match(/--allow-env=(\S+)/)?.[1] ?? "").split(",").sort();

describe("preview workflow", () => {
  it("sets up a new preview after the deploy, and reaches only the preview", async () => {
    const deploy = jobText(await readWorkflow(), "deploy");
    const setup = stepText(deploy, "Set up the preview");

    expect(deploy.indexOf("name: Set up the preview")).toBeGreaterThan(
      deploy.indexOf("name: Deploy the build to the existing preview"),
    );
    expectIncludesAll(setup, [
      'site_hosts="$(deno run scripts/update-mode-hosts.ts "$SITE_URL")"',
      '--allow-net="$site_hosts"',
      'scripts/preview.ts configure "$SITE_URL"',
    ]);
    expect(setup).not.toContain("api.bunny.net");
    expect(setup).not.toContain("BUNNY_");
  });

  it("seeds the preview after setup, and reaches only the preview", async () => {
    const deploy = jobText(await readWorkflow(), "deploy");
    const seed = stepText(deploy, "Add the preview example records");

    expect(
      deploy.indexOf("name: Add the preview example records"),
    ).toBeGreaterThan(deploy.indexOf("name: Set up the preview"));
    expectIncludesAll(seed, [
      'site_hosts="$(deno run scripts/update-mode-hosts.ts "$SITE_URL")"',
      '--allow-net="$site_hosts"',
      'scripts/preview.ts seed "$SITE_URL"',
    ]);
    expect(seed).not.toContain("api.bunny.net");
    expect(seed).not.toContain("BUNNY_");
  });

  it("deletes the Stripe webhooks when it deletes the preview", async () => {
    const cleanup = jobText(await readWorkflow(), "cleanup");

    expectIncludesAll(stepText(cleanup, "Delete the preview"), [
      "--allow-env=BUNNY_ACCESS_KEY,BUNNY_API_KEY,STRIPE_SECRET_KEY,LIBSQL_JS_DEV",
      "--allow-net=api.bunny.net,api.stripe.com",
      'scripts/preview.ts remove "$BRANCH"',
    ]);
    expect(stepText(cleanup, "Check the secrets this run needs")).toContain(
      "scripts/ci/require-env.sh BUNNY_ACCESS_KEY STRIPE_SECRET_KEY",
    );
  });

  it("runs on the events of a pull request", async () => {
    expectIncludesAll(await readWorkflow(), [
      "pull_request:",
      "types: [opened, reopened, synchronize, labeled, closed]",
    ]);
  });

  it("runs one job at a time for each branch and never cancels a run", async () => {
    const text = await readWorkflow();

    expect(text).toMatch(
      /concurrency:\n {2}group: preview-\$\{\{ github\.event\.pull_request\.head\.ref \|\| inputs\.branch \}\}\n {2}cancel-in-progress: false\n/,
    );
  });

  it("gives a fork no preview", async () => {
    const check = jobText(await readWorkflow(), "check");

    expect(check).toContain(
      `if: ${githubValue("github.event.pull_request.head.repo.full_name == github.repository")}`,
    );
  });

  it("makes no new preview for a pull request that is closed by the time the run starts", async () => {
    const text = await readWorkflow();
    const deploy = jobText(text, "deploy");

    expectIncludesAll(jobText(text, "check"), [
      'gh api "repos/$REPOSITORY/pulls/$PULL_REQUEST" --jq .state',
    ]);
    expectIncludesAll(deploy, [
      "needs: check",
      "github.event.action != 'closed'",
      "needs.check.outputs.open == 'true'",
    ]);
  });

  it("makes a preview only for a pull request with the has-preview label", async () => {
    const text = await readWorkflow();
    const check = jobText(text, "check");
    const deploy = jobText(text, "deploy");

    expectIncludesAll(check, [
      `--jq 'any(.labels[]; .name == "has-preview")'`,
      `has_preview: ${githubValue("steps.state.outputs.has_preview")}`,
    ]);
    expectIncludesAll(deploy, [
      "github.event.action != 'labeled' || github.event.label.name == 'has-preview'",
      "needs.check.outputs.has_preview == 'true'",
    ]);
  });

  it("builds the current guide videos without publishing them", async () => {
    const deploy = jobText(await readWorkflow(), "deploy");

    expect(deploy).not.toContain("publish-guide-videos");
    expect(deploy).not.toContain("guide_videos:");
    expect(deploy).toContain("uses: $/.github/actions/build-bunny-script");
    expect(deploy).toContain(
      `cdn_url: ${githubValue("secrets.CDN_STAGING_URL")}`,
    );
  });

  it("deletes the preview of a closed pull request, merged or not", async () => {
    const cleanup = jobText(await readWorkflow(), "cleanup");

    expectIncludesAll(cleanup, [
      `if: ${githubValue("github.event.action == 'closed'")}`,
      `ref: ${githubValue("github.event.pull_request.head.sha")}`,
      'scripts/preview.ts remove "$BRANCH"',
    ]);
  });

  it("lets a person delete the preview of a named branch by hand", async () => {
    const text = await readWorkflow();
    const reset = jobText(text, "reset");

    expectIncludesAll(text, [
      "workflow_dispatch:",
      "        required: true\n        type: string\n",
    ]);
    expectIncludesAll(reset, [
      `if: ${githubValue("github.event_name == 'workflow_dispatch'")}`,
      'scripts/preview.ts remove "$BRANCH"',
    ]);
    expect(reset).not.toContain("pull_request");
  });

  it("keeps a hand start out of the jobs of a pull request", async () => {
    const text = await readWorkflow();

    expect(jobText(text, "check")).toContain(
      "github.event.pull_request.head.repo",
    );
    for (const job of ["deploy", "cleanup"]) {
      expect(jobText(text, job)).toContain("needs: check");
    }
  });

  it("names the preview environment in each job that reads a secret", async () => {
    const text = await readWorkflow();

    expect(jobText(text, "cleanup")).toMatch(/^ {4}environment: preview$/m);
    expect(jobText(text, "reset")).toMatch(/^ {4}environment: preview$/m);
    expect(jobText(text, "check")).not.toContain("secrets.");
  });

  it("links the deployment of each preview to its address", async () => {
    const deploy = jobText(await readWorkflow(), "deploy");

    expectIncludesAll(deploy, [
      "    environment:\n      name: preview\n",
      `      url: ${githubValue("steps.preview.outputs.site_url")}\n`,
    ]);
  });

  it("reads only the preview secrets", async () => {
    const names = [
      ...codeOf(await readWorkflow()).matchAll(/\bsecrets\.([A-Z_]+)/g),
    ].map(([, name]) => name);

    expect(unique(names).sort()).toEqual(PREVIEW_SECRETS);
  });

  it("never reads the key that serves the fleet or the production Bunny key", async () => {
    const text = codeOf(await readWorkflow());

    for (const name of [
      "MAIN_INSTANCE_KEY",
      "MAIN_INSTANCE",
      "BUNNY_ACCESS_KEY }}",
      "BUNNY_SCRIPT_ID",
    ]) {
      expect(text).not.toContain(`secrets.${name}`);
    }
  });

  it("hands the branch name to each script through the environment", async () => {
    const text = codeOf(await readWorkflow());

    expect(
      text.match(/BRANCH: \$\{\{ github\.event\.pull_request\.head\.ref \}\}/g),
    ).toHaveLength(2);
    expect(text.match(/BRANCH: \$\{\{ inputs\.branch \}\}/g)).toHaveLength(1);
    expect(text).not.toMatch(/scripts\/preview\.ts \w+ "?\$\{\{/);
  });

  for (const [job, name, readNames, keys] of SCRIPT_STEPS) {
    it(`lets "${name}" read exactly the variables that its code asks for`, async () => {
      const step = stepText(jobText(await readWorkflow(), job), name);
      const asked = requestedBy(readNames);

      expect(allowedEnv(step)).toEqual(
        [...keys, ...NON_SECRET_ENV, ...asked].sort(),
      );
      for (const variable of asked) {
        expect(step).toContain(
          `          ${variable}: ${githubValue(`secrets.${variable}`)}\n`,
        );
      }
    });
  }

  it("checks the secrets before the build and deploys an old preview through the update-mode action", async () => {
    const deploy = jobText(await readWorkflow(), "deploy");

    expect(deploy.indexOf("Check the secrets this run needs")).toBeLessThan(
      deploy.indexOf("uses: $/.github/actions/build-bunny-script"),
    );
    expectIncludesAll(deploy, [
      "scripts/ci/require-env.sh",
      "scripts/ci/check-credentials.sh bunny cdn-zone",
      `if: ${githubValue("steps.preview.outputs.published == 'false'")}`,
      "uses: $/.github/actions/deploy-bunny-script",
    ]);
  });
});
