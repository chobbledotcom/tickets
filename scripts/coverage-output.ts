import { join } from "node:path";
import { removeTreeIfPresent } from "./cleanup.ts";
import { projectRoot } from "./project-root.ts";

export const COVERAGE_OUTPUT_DIR = join(projectRoot, "coverage");

export const removeOldCoverageOutput = (
  coverageDir = COVERAGE_OUTPUT_DIR,
): Promise<void> => removeTreeIfPresent(coverageDir);
