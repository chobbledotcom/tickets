/** Shared helpers for asserting against `.github/workflows/test.yml`. */

export const TEST_WORKFLOW_PATH = ".github/workflows/test.yml";

export const readTestWorkflow = (): Promise<string> =>
  Deno.readTextFile(TEST_WORKFLOW_PATH);

/** The YAML body of one job, which ends at the next two-space job key. */
export const workflowJobBody = (workflow: string, job: string): string => {
  const start = workflow.indexOf(`\n  ${job}:\n`);
  if (start < 0) {
    throw new Error(`${TEST_WORKFLOW_PATH} declares no ${job} job`);
  }
  const rest = workflow.slice(start + 1);
  const end = rest.search(/\n {2}[a-z-]+:\n/);
  return end < 0 ? rest : rest.slice(0, end);
};
