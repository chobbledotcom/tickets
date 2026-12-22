/**
 * One shell behind every registry check: read the registry, run the record
 * step that `--update` asks for, run the check against the state that
 * survives, and hold the registry to the merge base on `origin/main`.
 */

import { join } from "@std/path";
import * as v from "valibot";
import { once } from "#fp";
import type { CheckOutput } from "#scripts/check-report.ts";
import {
  COUNTS_SCHEMA,
  type Counts,
  type CountsCheck,
  countsRose,
} from "#scripts/check-runner.ts";
import { fileAtRevision } from "#scripts/file-at-revision.ts";
import { ownValue } from "#scripts/fp.ts";
import { mergeBaseCheckExit } from "#scripts/merge-base-check.ts";
import { mergeBaseOrThrow, type RunCommand } from "#scripts/precommit/git.ts";
import { readJsonOrThrow, writeJsonFile } from "#scripts/read-json.ts";
import { guardFindings } from "./merge-base.ts";
import { REGISTRIES, type RegistryName } from "./registries.ts";

/** Only new paths can carry counts that the base did not record. */
export interface MoveRequest {
  base: Counts;
  mergeBase: string;
  pending: Counts;
  root: string;
  run: RunCommand;
}

/** One registry check: the counts the tree holds now, and its run against the
 * accepted counts. */
export interface Ratchet {
  fresh(): Promise<Counts>;
  /** Each proven move and the count it retains from its predecessor. */
  moves?(request: MoveRequest): Promise<Counts>;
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

/** Subtract only imports that survive a move. No unused count can fund a
 * second file, even if the branch drops the entire predecessor. */
const chargeable = (counts: Counts, moves: Counts): Counts =>
  Object.fromEntries(
    Object.entries(counts).flatMap(([file, count]): [string, number][] => {
      const credit = ownValue(moves, file);
      if (credit === undefined) return [[file, count]];
      return count > credit ? [[file, count - credit]] : [];
    }),
  );

/** A new move must pass the branch guard before the update can record it.
 * All other paths, even a move with a local record, keep the local ceiling. */
const canRecord = (
  recorded: Counts,
  fresh: Counts,
  moves: Counts,
  findings: string[],
): boolean => {
  if (findings.length > 0) return false;
  const newPaths = Object.keys(moves).map((file) => [file, fresh[file]]);
  return !countsRose({ ...Object.fromEntries(newPaths), ...recorded }, fresh);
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
  const readBase = once(() => baseCounts(relative, io.run, mergeBase));
  const base = ratchet.moves && (await readBase());
  const pending = update ? await ratchet.fresh() : recorded;
  const moves =
    ratchet.moves && base
      ? await ratchet.moves({
          base,
          mergeBase,
          pending,
          root: io.root,
          run: io.run,
        })
      : {};
  const moved = Object.keys(moves).length > 0;
  const guard = (original: Counts | undefined, counts: Counts) =>
    guardFindings(original, moved ? chargeable(counts, moves) : counts, entry);
  const proposed = update && moved ? guard(base, pending) : undefined;
  const save =
    update &&
    (proposed
      ? canRecord(recorded, pending, moves, proposed)
      : !countsRose(recorded, pending));
  if (save) await writeJsonFile(path, pending);
  const accepted = save ? pending : recorded;
  const checkCode = await ratchet.run(accepted, io.output);
  const guardCode = await mergeBaseCheckExit<Counts | undefined>(
    mergeBase,
    {
      findings: (original) =>
        proposed && (save || proposed.length > 0)
          ? proposed
          : guard(original, accepted),
      readBase,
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
