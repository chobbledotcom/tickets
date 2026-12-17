import { join } from "node:path";
import type { Envelope } from "@cucumber/messages";
import { removeTreeIfPresent } from "#scripts/cleanup.ts";
import {
  environmentTasks,
  processEnvironment,
} from "#scripts/environment-values.ts";
import { collectItemsAsync } from "#scripts/fp.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { readSpecCatalog } from "./catalog.ts";
import {
  type IRunConfiguration,
  loadConfiguration,
  runCucumber,
} from "./cucumber-api.ts";
import { failureSummaries, messageIssues } from "./messages.ts";
import { shouldCheckUnusedSteps } from "./options.ts";
import { specWorkerCount } from "./parallel.ts";
import { SPEC_REPORT_DIR, SPEC_SUPPORT_GLOBS } from "./paths.ts";
import { selectSpecCases } from "./selection.ts";
import type { SpecCatalog } from "./types.ts";

export interface RunSpecsOptions {
  paths?: string[];
  reports?: boolean;
  tags?: string;
}

export interface SpecRunSummary {
  failures: string[];
  success: boolean;
}

export interface SpecRunEnvironment {
  env?: Record<string, string>;
  reportDir: string;
  support: string[];
}

interface CompleteRunSpecsOptions {
  enforceUnused: boolean;
  parallel: number;
  paths: string[];
  reports: boolean;
  tags: string;
}

interface SpecRunControls {
  beforeRun?: (catalog: SpecCatalog) => void | Promise<void>;
  env?: Record<string, string>;
  onSuccess?: (
    messages: Envelope[],
    catalog: SpecCatalog,
  ) => void | Promise<void>;
  parallel?: number;
}

/** A tag no Feature carries, so asking for it selects nothing at all. */
const NO_MATCHING_CASE_TAG = "@__tickets_no_matching_case__";

export const DEFAULT_SPEC_ENVIRONMENT: SpecRunEnvironment = {
  reportDir: SPEC_REPORT_DIR,
  support: SPEC_SUPPORT_GLOBS,
};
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
  options: CompleteRunSpecsOptions,
  environment: SpecRunEnvironment,
): Promise<IRunConfiguration> => {
  const { runConfiguration } = await loadConfiguration(
    {
      file: false,
      provided: {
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

const prepareReports = async (reportDir: string): Promise<void> => {
  await removeTreeIfPresent(reportDir);
  await Deno.mkdir(reportDir, { recursive: true });
};

const runEnvironment = (
  environment: SpecRunEnvironment,
  controls: SpecRunControls,
): Record<string, string> | undefined => {
  if (environment.env === undefined && controls.env === undefined) return;
  return { ...environment.env, ...controls.env };
};

const executeCucumber = async (
  options: CompleteRunSpecsOptions,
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

export interface SpecBatchOptions {
  paths: string[];
  reports: boolean;
  tags: string;
}

/** Run one in-process Cucumber batch (parallel: 0) and return its messages. */
export const runSpecBatch = async (
  options: SpecBatchOptions,
  environment: SpecRunEnvironment,
): Promise<{ messages: Envelope[]; success: boolean }> => {
  if (options.reports) {
    await Deno.mkdir(environment.reportDir, { recursive: true });
  }
  return await executeCucumber(
    { ...options, enforceUnused: false, parallel: 0 },
    environment,
    environment.env,
  );
};

export interface PreparedSpecSelection {
  catalog: SpecCatalog;
  defaultWorkers: number;
  paths: string[];
  reports: boolean;
  selectedPaths: string[];
}

/** Prepare reports, load the catalog, select cases, and compute worker count. */
export const prepareSpecSelection = async (
  options: RunSpecsOptions,
  environment: SpecRunEnvironment,
  beforeRun?: (catalog: SpecCatalog) => void | Promise<void>,
): Promise<PreparedSpecSelection> => {
  // Only a missing value takes the default, so an explicit one always wins.
  const { paths = ["specs"], reports = true, tags = "" } = options;
  if (reports) await prepareReports(environment.reportDir);
  const catalog = await readSpecCatalog(paths);
  await beforeRun?.(catalog);
  const selectedPaths = selectSpecCases(catalog, tags);
  const defaultWorkers = specWorkerCount(
    selectedPaths.length,
    Deno.env.get("DENO_JOBS"),
    navigator.hardwareConcurrency,
  );
  return { catalog, defaultWorkers, paths, reports, selectedPaths };
};

export const runSpecs = async (
  options: RunSpecsOptions = {},
  environment: SpecRunEnvironment = DEFAULT_SPEC_ENVIRONMENT,
  controls: SpecRunControls = {},
): Promise<SpecRunSummary> => {
  const { catalog, defaultWorkers, paths, reports, selectedPaths } =
    await prepareSpecSelection(options, environment, controls.beforeRun);
  const { parallel = defaultWorkers } = controls;
  const complete: CompleteRunSpecsOptions = {
    enforceUnused: shouldCheckUnusedSteps(options),
    parallel,
    paths: selectedPaths.length > 0 ? selectedPaths : paths,
    reports,
    tags:
      selectedPaths.length === 0 && options.tags !== undefined
        ? NO_MATCHING_CASE_TAG
        : "",
  };
  const { messages, success: cucumberSuccess } = await executeCucumber(
    complete,
    environment,
    runEnvironment(environment, controls),
  );
  const issues = messageIssues(messages, complete.enforceUnused);
  for (const issue of issues) console.error(issue);
  const success = cucumberSuccess && issues.length === 0;
  if (success) await controls.onSuccess?.(messages, catalog);
  return {
    failures: success ? [] : [...failureSummaries(messages), ...issues],
    success,
  };
};
