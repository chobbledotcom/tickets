import { relative } from "node:path";
import {
  type CheckOutput,
  consoleOutput,
  reportCheck,
} from "#scripts/check-report.ts";
import { fileFindingLines } from "#scripts/check-runner.ts";
import { assertRegularFile, collectTlaSources } from "#scripts/tla/files.ts";
import {
  VERIFICATION_MODULES,
  verificationModuleFor,
} from "#scripts/verify-models/registry.ts";
import { collectSourceFiles } from "#scripts/walk-files.ts";
import { findModuleIssues, findRegistryIssues } from "./rules.ts";
import { symbolicFindings } from "./symbolic.ts";

interface SourceFiles {
  collect: typeof collectTlaSources;
  stat: (path: string) => Promise<Pick<Deno.FileInfo, "isFile">>;
}

const sourceFiles: SourceFiles = {
  collect: collectTlaSources,
  stat: Deno.stat,
};

const report = (output: CheckOutput, found: string[]): number =>
  reportCheck({
    ...output,
    found,
    guide: "docs/model-verification.md",
    noun: "TLA standard",
    success:
      "TLA standards: every maintained model and helper has a valid declaration.",
  });

/** Read declarations and sources without loading or running a fact producer. */
export const checkVerification = async (
  output: CheckOutput = consoleOutput,
  access: SourceFiles = sourceFiles,
): Promise<number> => {
  const files = await access.collect(["verification"]);
  const registryFound = fileFindingLines(
    "scripts/verify-models/registry.ts",
    findRegistryIssues(VERIFICATION_MODULES, files),
  );
  if (registryFound.length > 0) return report(output, registryFound);
  const found = (
    await Promise.all(
      files.map(async (file) => {
        const name = relative(Deno.cwd(), file);
        return fileFindingLines(
          name,
          findModuleIssues(
            name,
            await Deno.readTextFile(file),
            verificationModuleFor(name),
          ),
        );
      }),
    )
  ).flat();
  const context = new Set(
    VERIFICATION_MODULES.flatMap((entry) => entry.context),
  );
  for (const path of context) {
    await assertRegularFile(
      path,
      "The review context is not a source file",
      access.stat,
    );
  }
  const modelFiles = await Promise.all(
    ["scripts/verify-models", "verification"].map(collectSourceFiles),
  );
  const sources = new Set([...modelFiles.flat(), ...context]);
  const expressions = await symbolicFindings(
    [...sources].filter((file) => !file.endsWith(".tla")),
  );
  return report(output, [...found, ...expressions]);
};
