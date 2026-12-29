import { join } from "@std/path";
import {
  type CheckOutput,
  consoleOutput,
  formatFinding,
  reportCheck,
} from "#scripts/check-report.ts";
import { fileFindingLines } from "#scripts/check-runner.ts";
import { projectRoot, rel } from "#scripts/project-root.ts";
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

const specificationIssues = (sources: readonly string[]) => {
  const declared = new Set(
    VERIFICATION_MODULES.flatMap((entry) =>
      entry.kind === "model" ? [`verification/${entry.module}.model`] : [],
    ),
  );
  const found = new Set(
    sources.filter((path) => path.endsWith(".model")).map(rel),
  );
  return [
    ...Array.from(found.difference(declared), (path) =>
      formatFinding(path, {
        fix: "Register the model or remove this file.",
        problem: "No model owns this specification.",
        rule: "unregistered-model",
      }),
    ),
    ...Array.from(declared.difference(found), (path) =>
      formatFinding(path, {
        fix: "Supply the English specification.",
        problem: "A registered model has no specification.",
        rule: "missing-model",
      }),
    ),
  ];
};

/** Read declarations and sources without loading or running a fact producer. */
export const checkVerification = async (
  output: CheckOutput = consoleOutput,
  access: SourceFiles = sourceFiles,
): Promise<number> => {
  const sourcesOnDisk = await access.collect(
    [join(projectRoot, "verification")],
    true,
  );
  const inventory = specificationIssues(sourcesOnDisk);
  if (inventory.length > 0) return report(output, inventory);
  const files = sourcesOnDisk.filter((path) => path.endsWith(".tla"));
  const registryFound = fileFindingLines(
    "scripts/verify-models/registry.ts",
    findRegistryIssues(VERIFICATION_MODULES, files),
  );
  if (registryFound.length > 0) return report(output, registryFound);
  const found = (
    await Promise.all(
      files.map(async (file) => {
        const name = rel(file);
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
      join(projectRoot, path),
      "The review context is not a source file",
      access.stat,
    );
  }
  const modelFiles = await Promise.all(
    ["scripts/verify-models", "verification"].map((path) =>
      collectSourceFiles(join(projectRoot, path)),
    ),
  );
  const sources = new Set([...modelFiles.flat(), ...context]);
  const expressions = await symbolicFindings(
    [...sources].filter((file) => !/\.(tla|model)$/.test(file)),
  );
  return report(output, [...found, ...expressions]);
};
