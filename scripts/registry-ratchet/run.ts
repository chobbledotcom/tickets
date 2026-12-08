/**
 * One shell behind every registry check: read the registry, run the record
 * step that `--update` asks for, run the check against the state that
 * survives, and hold the registry to the merge base on `origin/main`.
 */

import { join } from "@std/path";
import * as v from "valibot";
import type { CheckOutput } from "#scripts/check-report.ts";
import {
  COUNTS_SCHEMA,
  type Counts,
  type CountsCheck,
  countsRose,
} from "#scripts/check-runner.ts";
import { fileAtRevision } from "#scripts/file-at-revision.ts";
import { mergeBaseCheckExit } from "#scripts/merge-base-check.ts";
import { mergeBaseOrThrow, type RunCommand } from "#scripts/precommit/git.ts";
import { readJsonOrThrow, writeJsonFile } from "#scripts/read-json.ts";
import { guardFindings } from "./merge-base.ts";
import { REGISTRIES, type RegistryName } from "./registries.ts";

/** One registry check: the counts the tree holds now, and its run against the
 * accepted counts. */
export interface Ratchet {
  fresh(): Promise<Counts>;
  /** The registry this ratchet serves. */
  name: RegistryName;
  run(accepted: Counts, output: CheckOutput): Promise<number>;
}

/** Where one run reads and reports: the command line, the output, the
 * repository root, and the git runner that finds the merge base. */
interface RatchetIo {
  args: readonly string[];
  output: CheckOutput;
  root: string;
  run: RunCommand;
}

/** The error a contributor meets for the retired `--seed` flag. */
const SEED_ERROR =
  "The --seed flag is gone. A registry only falls. Use --update after a fix, " +
  "or change the registry in a reviewed commit.";

/** Whether the command line asks to record a step. The retired `--seed` is
 * refused loudly. */
const updateRequested = (args: readonly string[]): boolean => {
  if (args.includes("--seed")) throw new Error(SEED_ERROR);
  return args.includes("--update");
};

/**
 * The record step. Without `--update` it changes nothing. Otherwise it builds
 * the fresh counts, records them at `path` when nothing rose, and answers what
 * the check must now compare against: the recorded counts when a rise was
 * refused, so the run that follows names the rise for what it is.
 */
const recordedState = async (
  path: string,
  update: boolean,
  recorded: Counts,
  fresh: () => Promise<Counts>,
): Promise<Counts> => {
  if (!update) return recorded;
  const freshState = await fresh();
  if (countsRose(recorded, freshState)) return recorded;
  await writeJsonFile(path, freshState);
  return freshState;
};

/** The registry at the merge base as one count per entry, or undefined when
 * the base holds no registry. */
const baseCounts = async (
  relative: string,
  run: RunCommand,
  mergeBase: string,
): Promise<Counts | undefined> => {
  const text = await fileAtRevision(run, mergeBase, relative);
  if (text === undefined) return;
  return v.parse(COUNTS_SCHEMA, JSON.parse(text));
};

/** Run one registry check and its merge-base guard, and return the process
 * exit code. Both report. The check's own failure takes the exit code. */
export const ratchetExit = async (
  name: RegistryName,
  ratchet: Ratchet,
  io: RatchetIo,
): Promise<number> => {
  if (ratchet.name !== name) {
    throw new Error(
      `The ${name} ratchet received the ${ratchet.name} ratchet.`,
    );
  }
  const entry = REGISTRIES[name];
  const relative = entry.file;
  const path = join(io.root, relative);
  const update = updateRequested(io.args);
  const recorded = await readJsonOrThrow(path, COUNTS_SCHEMA);
  const mergeBase = await mergeBaseOrThrow(io.run, `${name} ratchet`);
  const accepted = await recordedState(path, update, recorded, () =>
    ratchet.fresh(),
  );
  const checkCode = await ratchet.run(accepted, io.output);
  const guardCode = await mergeBaseCheckExit<Counts | undefined>(
    mergeBase,
    {
      findings: (base) => guardFindings(base, accepted, entry),
      readBase: (run, base) => baseCounts(relative, run, base),
      words: {
        guide: entry.guide,
        noun: `${name}-ratchet`,
        success: `No entry in ${relative} holds more ${entry.unit} than the merge base on origin/main.`,
      },
    },
    io.run,
    io.output,
  );
  return checkCode === 0 ? guardCode : checkCode;
};

/** A flat registry check over `roots`: its fresh counts and its run both read
 * the same trees. */
export const countsRatchet = (
  name: RegistryName,
  roots: readonly string[],
  fresh: (roots: readonly string[]) => Promise<Counts>,
  run: CountsCheck,
): Ratchet => ({
  fresh: () => fresh(roots),
  name,
  run: (accepted, output) => run(roots, accepted, output),
});
