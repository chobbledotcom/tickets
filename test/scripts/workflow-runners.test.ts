import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { flatMap } from "#fp";
import {
  codeLines,
  jobBlocks,
  jobName,
  matchingLines,
  workflowFiles,
  type YamlFile,
} from "./workflow-yaml.ts";

/** Standard GitHub-hosted runner label (Ubuntu, macOS, or Windows). */
const GITHUB_HOSTED_RUNNER = /^(?:ubuntu|macos|windows)-[a-z0-9.-]+$/;

/** Runner variable expression that falls back to ubuntu-latest on forks. */
const RUNNER_VAR_FALLBACK =
  /^\$\{\{ vars(?:\.RUNNER_\d+|\[matrix\.runner\]) \|\| 'ubuntu-latest' \}\}$/;

/** A GitHub expression, built without a template placeholder in the source. */
const githubValue = (expression: string): string =>
  ["$", "{{ ", expression, " }}"].join("");

const MATRIX_OS = githubValue("matrix.os");

const isAllowedRunner = (
  value: string,
  workflowHasUbicloud: boolean,
): boolean =>
  GITHUB_HOSTED_RUNNER.test(value) ||
  RUNNER_VAR_FALLBACK.test(value) ||
  (value === MATRIX_OS && !workflowHasUbicloud);

/** Names each job whose `runs-on:` cannot run on a fork without custom
 *  runners. */
const runnerProblems = ({ path, text }: YamlFile): string[] => {
  const workflowHasUbicloud = /ubicloud/i.test(codeLines(text).join("\n"));
  return jobBlocks(text).flatMap((job) => {
    const match = /^ {4}runs-on:(.*)$/m.exec(job);
    if (!match) return [];
    const value = (match[1] ?? "").trim();
    return isAllowedRunner(value, workflowHasUbicloud)
      ? []
      : [`${path}: ${jobName(job)} uses ${value || "(multiline)"}`];
  });
};

const FIXTURE = `jobs:
  github-hosted:
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
  runner-var:
    runs-on: \${{ vars.RUNNER_4 || 'ubuntu-latest' }}
    steps:
      - run: echo ok
  matrix-var:
    runs-on: \${{ vars[matrix.runner] || 'ubuntu-latest' }}
    steps:
      - run: echo ok
  reusable-call:
    uses: $/.github/workflows/publish-image.yml
  bare-ubicloud:
    runs-on: ubicloud-standard-4
    steps:
      - run: echo bad
  bare-matrix:
    runs-on: \${{ matrix.runner }}
    steps:
      - run: echo bad
  missing-fallback:
    runs-on: \${{ vars.RUNNER_4 }}
    steps:
      - run: echo bad
  wrong-var:
    runs-on: \${{ vars.CUSTOM_RUNNER || 'ubuntu-latest' }}
    steps:
      - run: echo bad
  multiline:
    runs-on:
      - ubicloud-standard-4
    steps:
      - run: echo bad`;

const OS_MATRIX_WITH_UBICLOUD = `jobs:
  plan:
    runs-on: ubuntu-latest
    steps:
      - run: echo '[{"os":"ubicloud-standard-4"}]'
  build:
    runs-on: \${{ matrix.os }}
    steps:
      - run: echo bad`;

const OS_MATRIX_GITHUB_HOSTED = `jobs:
  plan:
    runs-on: ubuntu-latest
    steps:
      - run: echo '[{"os":"ubuntu-latest"},{"os":"macos-latest"}]'
  build:
    runs-on: \${{ matrix.os }}
    steps:
      - run: echo ok`;

describe("workflow runners", () => {
  // Forks do not inherit repository variables or paid runners, so every job
  // must run on a GitHub-hosted runner or fall back to ubuntu-latest.
  it("every workflow job uses a GitHub-hosted runner or a RUNNER_* fallback", () => {
    const files = workflowFiles();
    expect(files.length).toBeGreaterThan(0);
    expect(flatMap(runnerProblems)(files)).toEqual([]);
  });

  it("no workflow hardcodes a Ubicloud runner label", () => {
    expect(matchingLines(/ubicloud/i)(workflowFiles())).toEqual([]);
  });

  it("the scan flags bare Ubicloud runners, unguarded matrices, and malformed fallbacks", () => {
    expect(runnerProblems({ path: "example.yml", text: FIXTURE })).toEqual([
      "example.yml: bare-ubicloud uses ubicloud-standard-4",
      `example.yml: bare-matrix uses ${githubValue("matrix.runner")}`,
      `example.yml: missing-fallback uses ${githubValue("vars.RUNNER_4")}`,
      `example.yml: wrong-var uses ${githubValue("vars.CUSTOM_RUNNER || 'ubuntu-latest'")}`,
      "example.yml: multiline uses (multiline)",
    ]);
  });

  it("the scan accepts a GitHub-hosted OS matrix and rejects one that names Ubicloud", () => {
    expect(
      runnerProblems({ path: "ok.yml", text: OS_MATRIX_GITHUB_HOSTED }),
    ).toEqual([]);
    expect(
      runnerProblems({ path: "bad.yml", text: OS_MATRIX_WITH_UBICLOUD }),
    ).toEqual([`bad.yml: build uses ${MATRIX_OS}`]);
  });
});
