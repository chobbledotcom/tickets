/**
 * Minimal in-process Cucumber execution leaf shared by `scripts/specs/run.ts`
 * and `scripts/specs/coverage-worker-job.ts`.
 *
 * Kept free of catalog, selection, CLI-option, and coordinator imports so
 * coverage worker subprocesses do not load or instrument unused script trees.
 */

import { join } from "node:path";
import type { Envelope } from "@cucumber/messages";
import {
  environmentTasks,
  processEnvironment,
} from "#scripts/environment-values.ts";
import { collectItemsAsync } from "#scripts/fp.ts";
import { projectRoot } from "#scripts/project-root.ts";
import {
  type IRunConfiguration,
  loadConfiguration,
  runCucumber,
} from "./cucumber-api.ts";

export interface SpecRunEnvironment {
  env?: Record<string, string>;
  reportDir: string;
  support: string[];
}

export interface CucumberRunOptions {
  failFast: boolean;
  parallel: number;
  paths: string[];
  reports: boolean;
  tags: string;
}

const withProcessEnvironment = environmentTasks(processEnvironment);

const reportFormats = (reports: boolean, reportDir: string): string[] =>
  reports
    ? [
        "progress",
        `message:${join(reportDir, "cucumber.ndjson")}`,
        `html:${join(reportDir, "cucumber.html")}`,
        `junit:${join(reportDir, "cucumber.junit.xml")}`,
      ]
    : ["progress"];

const cucumberConfiguration = async (
  options: CucumberRunOptions,
  environment: SpecRunEnvironment,
): Promise<IRunConfiguration> => {
  const { runConfiguration } = await loadConfiguration(
    {
      file: false,
      provided: {
        failFast: options.failFast,
        format: reportFormats(options.reports, environment.reportDir),
        import: environment.support,
        order: "defined",
        parallel: options.parallel,
        paths: options.paths,
        publish: false,
        retry: 0,
        strict: true,
        tags: options.tags,
      },
    },
    { cwd: projectRoot },
  );
  return runConfiguration;
};

/** Run Cucumber with `options` under optional process `env` and collect messages. */
export const executeCucumber = async (
  options: CucumberRunOptions,
  environment: SpecRunEnvironment,
  env: Record<string, string> | undefined,
): Promise<{ messages: Envelope[]; success: boolean }> => {
  const { items: messages, result } = await collectItemsAsync(
    (emit: (message: Envelope) => void) =>
      withProcessEnvironment(env, async () =>
        runCucumber(
          await cucumberConfiguration(options, environment),
          { cwd: projectRoot },
          emit,
        ),
      ),
  );
  return { messages, success: result.success };
};

/** Run one in-process Cucumber batch (parallel: 0) and return its messages. */
export const runSpecBatch = async (
  options: Pick<CucumberRunOptions, "paths" | "reports">,
  environment: SpecRunEnvironment,
): Promise<{ messages: Envelope[]; success: boolean }> => {
  if (options.reports) {
    await Deno.mkdir(environment.reportDir, { recursive: true });
  }
  return await executeCucumber(
    { ...options, failFast: false, parallel: 0, tags: "" },
    environment,
    undefined,
  );
};
