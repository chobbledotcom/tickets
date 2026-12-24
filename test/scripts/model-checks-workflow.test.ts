import { describe, it } from "@std/testing/bdd";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { jobBlocks, jobName, yamlFile } from "./workflow-yaml.ts";

const WORKFLOW_PATH = ".github/workflows/model-checks.yml";
const UPLOAD_STEP_HEADER = "      - name: Upload model passes";

const findUploadStep = (workflowText: string): string => {
  const job = jobBlocks(workflowText).find(
    (block) => jobName(block) === "model-checks",
  );
  if (job === undefined) {
    throw new Error(`${WORKFLOW_PATH} declares no model-checks job`);
  }
  const start = job.indexOf(UPLOAD_STEP_HEADER);
  if (start < 0) {
    throw new Error(`${WORKFLOW_PATH} declares no Upload model passes step`);
  }
  const rest = job.slice(start);
  const nextStep = rest.indexOf("\n      - name:", UPLOAD_STEP_HEADER.length);
  return nextStep < 0 ? rest : rest.slice(0, nextStep);
};

describe("Model checks workflow", () => {
  // actions/upload-artifact@v4 skips dotfiles unless include-hidden-files is true.
  it("uploads the hidden pass directory", () => {
    const uploadStep = findUploadStep(yamlFile(WORKFLOW_PATH).text);
    expectIncludesAll(uploadStep, [
      "uses: actions/upload-artifact@",
      "path: .verify-models-passes",
      "if-no-files-found: error",
      "include-hidden-files: true",
    ]);
  });
});
