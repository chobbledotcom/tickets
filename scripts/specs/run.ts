import type { Envelope } from "@cucumber/messages";
import { removeTreeIfPresent } from "#scripts/cleanup.ts";
import {
  type CucumberRunOptions,
  executeCucumber,
  type SpecRunEnvironment,
} from "./batch.ts";
import { readSpecCatalog } from "./catalog.ts";
import {
  mergeWorkerSummaries,
  reportSpecOutcome,
  type SpecRunSummary,
  summarizeWorkerMessages,
} from "./messages.ts";
import { type SpecSelection, shouldCheckUnusedSteps } from "./options.ts";
import { specWorkerCount } from "./parallel.ts";
import { SPEC_REPORT_DIR, SPEC_SUPPORT_GLOBS } from "./paths.ts";
import { selectSpecCases } from "./selection.ts";
import type { SpecCatalog } from "./types.ts";

export type { SpecRunEnvironment } from "./batch.ts";
export type { SpecRunSummary } from "./messages.ts";

export interface SpecRunBaseOptions extends SpecSelection {
  reports?: boolean;
}

export interface RunSpecsOptions extends SpecRunBaseOptions {
  failFast?: boolean;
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

interface PreparedSpecSelection {
  catalog: SpecCatalog;
  defaultWorkers: number;
  paths: string[];
  reports: boolean;
  selectedPaths: string[];
}

/** A tag no Feature carries, so asking for it selects nothing at all. */
const NO_MATCHING_CASE_TAG = "@__tickets_no_matching_case__";

export const DEFAULT_SPEC_ENVIRONMENT: SpecRunEnvironment = {
  reportDir: SPEC_REPORT_DIR,
  support: SPEC_SUPPORT_GLOBS,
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
  const complete: CucumberRunOptions = {
    failFast: options.failFast ?? false,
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
  const outcome = reportSpecOutcome(
    mergeWorkerSummaries(
      [summarizeWorkerMessages(messages, cucumberSuccess)],
      shouldCheckUnusedSteps(options, cucumberSuccess),
    ),
  );
  if (outcome.success) await controls.onSuccess?.(messages, catalog);
  return outcome;
};
