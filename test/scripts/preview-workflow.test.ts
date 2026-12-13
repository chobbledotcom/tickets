import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { unique } from "#fp";
import { readCopiedSecrets } from "#scripts/preview/copied-secrets.ts";
import {
  readOwner,
  readSitePlan,
  readStripeKey,
} from "#scripts/preview/site-plan.ts";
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

/** One `deno run` command of a step: the flags that it passes, in order, and
 *  the script that it runs. */
type RunCommand = { flags: string[]; script: string };

/** The `deno run` commands of one step, in order. Each command starts at the
 *  start of a line and continues with `\` to the script that it runs. */
const runCommands = (step: string): RunCommand[] =>
  step
    .split(/^ {10}deno run \\\n/m)
    .slice(1)
    .map((block) => {
      const lines = block
        .split("\n")
        .map((line) => line.trim().replace(/\\$/, "").trim())
        .filter((line) => line !== "");
      const script = lines.find((line) => line.startsWith("scripts/"));
      if (script === undefined) {
        throw new Error("A deno run command of the step names no script.");
      }
      return {
        flags: lines.filter((line) => line.startsWith("--")),
        script,
      };
    });

/** The command of a step that runs the named subcommand of the preview
 *  script. */
const commandIn = (step: string, subcommand: string): RunCommand => {
  const wanted = `scripts/preview.ts ${subcommand} `;
  const command = runCommands(step).find(({ script }) =>
    script.startsWith(wanted),
  );
  if (command === undefined) {
    throw new Error(`The step runs no ${subcommand} command.`);
  }
  return command;
};

/** Variables the preview scripts read that are not secrets. The libsql
 *  package reads its build flag when it loads. */
const NON_SECRET_ENV = ["LIBSQL_JS_DEV"];

/** The variables that name the Bunny key. The key has another secret name. */
const BUNNY_KEYS = ["BUNNY_ACCESS_KEY", "BUNNY_API_KEY"];

type ReadNames = (getEnv: (key: string) => string | undefined) => unknown;

/** The step that completes the setup of a new preview and adds its example
 *  records, in one devenv shell. */
const SETUP_STEP = "Set up the preview and add the example records";

/** A `deno run` command of the workflow: the job and step that run it, the
 *  subcommand of the preview script that it names, the reader of the variables
 *  that its code asks for, and the variables that the reader does not ask
 *  for. A final `true` says that the command reads every variable, because the
 *  app modules that it loads read the app environment. A step that runs
 *  several commands lists each one. */
type ScriptCommand = [
  job: string,
  step: string,
  subcommand: string,
  readNames: ReadNames,
  keys: string[],
  readsAllEnv?: true,
];

const SCRIPT_COMMANDS: ScriptCommand[] = [
  [
    "deploy",
    "Create or complete the preview",
    "ensure",
    readCopiedSecrets,
    BUNNY_KEYS,
  ],
  ["deploy", SETUP_STEP, "configure", readSitePlan, []],
  ["deploy", SETUP_STEP, "seed", readOwner, [], true],
  ["cleanup", "Delete the preview", "remove", readStripeKey, BUNNY_KEYS],
  ["reset", "Delete the preview", "remove", readStripeKey, BUNNY_KEYS],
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

describe("preview workflow", () => {
  it("sets up a new preview and adds its example records in one step, after the deploy", async () => {
    const deploy = jobText(await readWorkflow(), "deploy");
    const setup = stepText(deploy, SETUP_STEP);

    expect(deploy.indexOf(`name: ${SETUP_STEP}`)).toBeGreaterThan(
      deploy.indexOf("name: Deploy the build to the existing preview"),
    );
    expect(setup).toContain(
      'site_hosts="$(deno run scripts/update-mode-hosts.ts "$SITE_URL")"',
    );
    expect(runCommands(setup).map(({ script }) => script)).toEqual([
      'scripts/preview.ts configure "$SITE_URL"',
      'scripts/preview.ts seed "$SITE_URL"',
    ]);
  });

  it("reaches only the preview from each command of the setup step", async () => {
    const deploy = jobText(await readWorkflow(), "deploy");
    const setup = stepText(deploy, SETUP_STEP);

    expect(runCommands(setup)).toHaveLength(2);
    for (const { flags } of runCommands(setup)) {
      expect(flags.slice(1)).toEqual([
        "--allow-read",
        '--allow-net="$site_hosts"',
        "--allow-sys",
        "--allow-ffi",
      ]);
    }
    expect(setup.match(/update-mode-hosts\.ts/g) ?? []).toHaveLength(1);
    expect(setup).not.toContain("api.bunny.net");
    expect(setup).not.toContain("BUNNY_");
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

  for (const [
    job,
    name,
    subcommand,
    readNames,
    keys,
    readsAllEnv,
  ] of SCRIPT_COMMANDS) {
    it(`lets the ${subcommand} command of "${name}" read exactly the variables that its code asks for`, async () => {
      const step = stepText(jobText(await readWorkflow(), job), name);
      const flags = commandIn(step, subcommand).flags;
      const envFlag = flags[0] ?? "";
      const asked = requestedBy(readNames);

      if (readsAllEnv === true) {
        expect(envFlag).toEqual("--allow-env");
      } else {
        expect(envFlag.slice("--allow-env=".length).split(",").sort()).toEqual(
          [...keys, ...NON_SECRET_ENV, ...asked].sort(),
        );
      }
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
