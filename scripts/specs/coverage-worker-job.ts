/**
 * Worker-side job schema and runner for Cucumber coverage subprocesses.
 *
 * Kept separate from `scripts/specs/coverage-run.ts` so `coverage-worker.ts`
 * loads only this leaf module and `scripts/specs/batch.ts` under `--coverage`.
 */

import * as v from "valibot";
import { readParsedJson, writeJsonFile } from "#scripts/read-json.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";
import { runSpecBatch } from "./batch.ts";
import { summarizeWorkerMessages } from "./messages.ts";

const nonEmptyTextList = v.array(NonEmptyTextSchema);

export const SpecCoverageJobSchema = v.strictObject({
  paths: v.pipe(nonEmptyTextList, v.minLength(1)),
  reportDir: NonEmptyTextSchema,
  reports: v.boolean(),
  summaryPath: NonEmptyTextSchema,
  support: nonEmptyTextList,
});

export type SpecCoverageJob = v.InferOutput<typeof SpecCoverageJobSchema>;

/** Run one Cucumber worker batch described by `jobPath` and write its summary. */
export const runSpecWorkerFromFile = async (jobPath: string): Promise<void> => {
  const job = await readParsedJson(jobPath, SpecCoverageJobSchema);
  const { messages, success } = await runSpecBatch(
    { paths: job.paths, reports: job.reports },
    { reportDir: job.reportDir, support: job.support },
  );
  await writeJsonFile(
    job.summaryPath,
    summarizeWorkerMessages(messages, success),
  );
};
