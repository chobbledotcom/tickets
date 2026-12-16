import { join, relative, resolve } from "node:path";
import { sumOf } from "#fp";
import { type CheckOutput, consoleOutput } from "#scripts/check-report.ts";
import { makeScratchDir } from "#scripts/scratch.ts";
import { collectTlaSources } from "#scripts/tla/files.ts";
import { ensureJscpd } from "./jscpd/install.ts";
import { jscpdEnv } from "./jscpd/scans.ts";
import {
  type PreparedSource,
  prepareSource,
  translateReport,
} from "./tla-cpd/prepare.ts";

export interface CheckTlaOptions {
  readonly binaryPath?: string;
  readonly output?: CheckOutput;
}

export const checkTla = async (
  inputs: readonly string[],
  options: CheckTlaOptions = {},
): Promise<number> => {
  const out = options.output ?? consoleOutput;
  const files = await collectTlaSources(inputs);
  const work = await makeScratchDir("tla-cpd-");
  try {
    const preparedDirectory = resolve(work, "tokens");
    const outputDirectory = resolve(work, "report");
    await Deno.mkdir(preparedDirectory);
    const preparedEntries = await Promise.all(
      files.map(async (file, index): Promise<[string, PreparedSource]> => {
        const prepared = prepareSource(
          relative(Deno.cwd(), file),
          await Deno.readTextFile(file),
        );
        const path = join(preparedDirectory, `${index}.txt`);
        await Deno.writeTextFile(path, prepared.encoded);
        return [path, prepared];
      }),
    );
    const sources = new Map(preparedEntries);
    const tokenCount = sumOf(
      (prepared: PreparedSource) => prepared.tokens.length,
    )(sources.values());
    if (tokenCount === 0)
      throw new Error("No TLA tokens found in prepared inputs");
    const config = resolve(work, "jscpd.json");
    await Deno.writeTextFile(
      config,
      JSON.stringify({
        absolute: true,
        exitCode: 1,
        format: ["txt"],
        gitignore: false,
        minLines: 1,
        minTokens: 19,
        noTips: true,
        output: outputDirectory,
        reporters: ["json"],
        threshold: 0,
      }),
    );
    const binary = options.binaryPath ?? (await ensureJscpd());
    const result = await new Deno.Command(binary, {
      args: ["--config", config, preparedDirectory],
      env: jscpdEnv(Deno.env.toObject()),
      stderr: "piped",
      stdout: "piped",
    }).output();
    const reportPath = join(outputDirectory, "jscpd-report.json");
    const report = translateReport(
      JSON.parse(await Deno.readTextFile(reportPath)),
      sources,
    );
    const publishedPath = join(
      await makeScratchDir("tla-cpd-report-"),
      "jscpd-report.json",
    );
    await Deno.writeTextFile(publishedPath, JSON.stringify(report, null, 2));
    out.log(`TLA CPD report: ${publishedPath}`);
    const duplicates = report.duplicates;
    if (!Array.isArray(duplicates))
      throw new Error("Missing translated clones");
    for (const clone of duplicates) {
      const { firstFile, secondFile } = clone;
      out.logError(
        `TLA clone: ${firstFile.name}:${firstFile.startLoc.line}:${firstFile.startLoc.column}-${firstFile.endLoc.line}:${firstFile.endLoc.column}`,
      );
      out.logError(
        `       and ${secondFile.name}:${secondFile.startLoc.line}:${secondFile.startLoc.column}-${secondFile.endLoc.line}:${secondFile.endLoc.column}`,
      );
    }
    if (duplicates.length > 0) {
      out.logError(
        "TLA duplication exceeds the non-negotiable 0% threshold. Extract a shared rule; do not rename, reorder, exclude sources or add ignore tags to hide duplication.",
      );
      return 1;
    }
    if (!result.success) {
      throw new Error(
        `jscpd failed (${result.code}): ${new TextDecoder().decode(result.stderr)}${new TextDecoder().decode(result.stdout)}`,
      );
    }
    out.log(
      `TLA CPD: ${files.length} sources, ${tokenCount} tokens, no clones`,
    );
    return 0;
  } finally {
    await Deno.remove(work, { recursive: true });
  }
};

if (import.meta.main) {
  try {
    Deno.exit(
      await checkTla(Deno.args.length === 0 ? ["verification"] : Deno.args),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    Deno.exit(1);
  }
}
